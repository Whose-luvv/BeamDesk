// BeamDesk service (Windows). Runs as LocalSystem and keeps one hidden
// BeamDesk host ("BeamDesk.exe --system-host") running as SYSTEM inside the
// session that owns the physical screen. Running as SYSTEM there is what
// lets the host follow Windows onto the sign-in screen, the Windows+L lock
// screen and UAC prompts, which no normal program can see or control.
//
// - Starts the host at boot, before anyone signs in.
// - Starts it again if it exits, with a growing pause if it keeps failing.
// - Moves it when the console session changes (fast user switching).
// - Stopping the service ends the host and everything it started (job object).
//
// Build: native/winservice/build.sh (MinGW). Installed by build/installer.nsh.
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#include <windows.h>
#include <wtsapi32.h>
#include <userenv.h>
#include <stdarg.h>
#include <stdio.h>
#include <wchar.h>

#define SERVICE_NAME L"BeamDesk"
#define NO_SESSION 0xFFFFFFFF

static SERVICE_STATUS_HANDLE status_handle;
static SERVICE_STATUS status;
static HANDLE stop_event, wake_event;
static WCHAR app[MAX_PATH], log_path[MAX_PATH];

static void say(const char *fmt, ...) {
  FILE *f = _wfopen(log_path, L"a");
  if (!f) return;
  fseek(f, 0, SEEK_END);
  if (ftell(f) > 1024 * 1024) { fclose(f); f = _wfopen(log_path, L"w"); if (!f) return; }
  SYSTEMTIME t; GetLocalTime(&t);
  fprintf(f, "%04d-%02d-%02d %02d:%02d:%02d ", t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond);
  va_list a; va_start(a, fmt); vfprintf(f, fmt, a); va_end(a);
  fputc('\n', f);
  fclose(f);
}

static void set_state(DWORD state) {
  status.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  status.dwCurrentState = state;
  status.dwControlsAccepted = state == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_SESSIONCHANGE : 0;
  status.dwWin32ExitCode = NO_ERROR;
  status.dwWaitHint = state == SERVICE_RUNNING || state == SERVICE_STOPPED ? 0 : 10000;
  if (status_handle) SetServiceStatus(status_handle, &status);
}

static DWORD WINAPI handler(DWORD control, DWORD type, LPVOID data, LPVOID context) {
  (void)type; (void)data; (void)context;
  switch (control) {
    case SERVICE_CONTROL_STOP:
    case SERVICE_CONTROL_SHUTDOWN:
      set_state(SERVICE_STOP_PENDING);
      SetEvent(stop_event);
      return NO_ERROR;
    case SERVICE_CONTROL_SESSIONCHANGE:
      SetEvent(wake_event);
      return NO_ERROR;
    case SERVICE_CONTROL_INTERROGATE:
      return NO_ERROR;
  }
  return ERROR_CALL_NOT_IMPLEMENTED;
}

// Starts the host as SYSTEM in `session`, inside a job that dies with it.
static HANDLE launch(DWORD session, HANDLE *job_out) {
  HANDLE self = NULL, token = NULL, job = NULL;
  void *env = NULL;
  PROCESS_INFORMATION pi = { 0 };
  STARTUPINFOW si;
  WCHAR desktop[] = L"winsta0\\default";
  WCHAR cmd[MAX_PATH + 64];
  HANDLE result = NULL;
  ZeroMemory(&si, sizeof si); si.cb = sizeof si;

  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_ALL_ACCESS, &self)) { say("OpenProcessToken failed: %lu", GetLastError()); goto done; }
  if (!DuplicateTokenEx(self, TOKEN_ALL_ACCESS, NULL, SecurityImpersonation, TokenPrimary, &token)) { say("DuplicateTokenEx failed: %lu", GetLastError()); goto done; }
  if (!SetTokenInformation(token, TokenSessionId, &session, sizeof session)) { say("SetTokenInformation(session %lu) failed: %lu", session, GetLastError()); goto done; }
  if (!CreateEnvironmentBlock(&env, token, FALSE)) env = NULL;

  job = CreateJobObjectW(NULL, NULL);
  if (job) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limit = { 0 };
    limit.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    SetInformationJobObject(job, JobObjectExtendedLimitInformation, &limit, sizeof limit);
  }
  si.lpDesktop = desktop;
  si.dwFlags = STARTF_FORCEOFFFEEDBACK; // no busy cursor next to the pointer while it starts
  swprintf(cmd, sizeof cmd / sizeof cmd[0], L"\"%ls\" --system-host --no-sandbox", app);
  if (!CreateProcessAsUserW(token, app, cmd, NULL, NULL, FALSE,
                            CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW | CREATE_SUSPENDED, env, NULL, &si, &pi)) {
    say("CreateProcessAsUser failed: %lu", GetLastError());
    goto done;
  }
  if (job && !AssignProcessToJobObject(job, pi.hProcess)) say("AssignProcessToJobObject failed: %lu", GetLastError());
  ResumeThread(pi.hThread);
  CloseHandle(pi.hThread);
  say("host started in session %lu (pid %lu)", session, pi.dwProcessId);
  result = pi.hProcess;
  *job_out = job; job = NULL;

done:
  if (env) DestroyEnvironmentBlock(env);
  if (token) CloseHandle(token);
  if (self) CloseHandle(self);
  if (job) CloseHandle(job);
  return result;
}

static void end_host(HANDLE *child, HANDLE *job) {
  if (*job) { TerminateJobObject(*job, 0); }
  else if (*child) TerminateProcess(*child, 0);
  if (*child) { WaitForSingleObject(*child, 5000); CloseHandle(*child); }
  if (*job) CloseHandle(*job);
  *child = NULL; *job = NULL;
}

static void run(void) {
  HANDLE child = NULL, job = NULL;
  DWORD child_session = NO_SESSION, pause = 1000;
  ULONGLONG started = 0;

  while (WaitForSingleObject(stop_event, 0) != WAIT_OBJECT_0) {
    DWORD session = WTSGetActiveConsoleSessionId();
    if (child && WaitForSingleObject(child, 0) == WAIT_OBJECT_0) {
      DWORD code = 0;
      GetExitCodeProcess(child, &code);
      say("host exited with code %lu", code);
      end_host(&child, &job);
      // Keeps failing right away: wait longer each time, up to 30 s.
      pause = GetTickCount64() - started < 15000 ? (pause * 2 > 30000 ? 30000 : pause * 2) : 1000;
      if (WaitForSingleObject(stop_event, pause) == WAIT_OBJECT_0) break;
      continue;
    }
    if (child && session != child_session) {
      say("console moved from session %lu to %lu", child_session, session);
      end_host(&child, &job);
    }
    if (!child && session != NO_SESSION) {
      child = launch(session, &job);
      child_session = session;
      started = GetTickCount64();
      if (!child && WaitForSingleObject(stop_event, 5000) == WAIT_OBJECT_0) break;
    }
    HANDLE waits[3] = { stop_event, wake_event, child };
    WaitForMultipleObjects(child ? 3 : 2, waits, FALSE, 2000);
  }
  end_host(&child, &job);
}

static void WINAPI service_main(DWORD argc, LPWSTR *argv) {
  (void)argc; (void)argv;
  status_handle = RegisterServiceCtrlHandlerExW(SERVICE_NAME, handler, NULL);
  if (!status_handle) return;
  set_state(SERVICE_START_PENDING);
  set_state(SERVICE_RUNNING);
  say("service running, host: %ls", app);
  run();
  say("service stopped");
  set_state(SERVICE_STOPPED);
}

int wmain(int argc, wchar_t **argv) {
  // The host is BeamDesk.exe one folder up: <install>\resources\beamdesk-service.exe.
  WCHAR self[MAX_PATH];
  GetModuleFileNameW(NULL, self, MAX_PATH);
  WCHAR *slash = wcsrchr(self, L'\\'); if (slash) *slash = 0;          // ...\resources
  slash = wcsrchr(self, L'\\'); if (slash) *slash = 0;                 // install folder
  swprintf(app, MAX_PATH, L"%ls\\BeamDesk.exe", self);

  WCHAR data[MAX_PATH];
  if (!GetEnvironmentVariableW(L"ProgramData", data, MAX_PATH)) wcscpy(data, L"C:\\ProgramData");
  swprintf(log_path, MAX_PATH, L"%ls\\BeamDesk\\service.log", data);

  stop_event = CreateEventW(NULL, TRUE, FALSE, NULL);
  wake_event = CreateEventW(NULL, FALSE, FALSE, NULL);

  if (argc > 1 && !wcscmp(argv[1], L"--version")) { wprintf(L"beamdesk-service 1, host %ls\n", app); return 0; }
  if (argc > 1 && !wcscmp(argv[1], L"--console")) { run(); return 0; } // for testing, as an administrator

  SERVICE_TABLE_ENTRYW table[] = { { (LPWSTR)SERVICE_NAME, service_main }, { NULL, NULL } };
  if (!StartServiceCtrlDispatcherW(table)) { wprintf(L"Run this as the BeamDesk Windows service.\n"); return 1; }
  return 0;
}
