# Everything needed to build the APK, from Ubuntu's own packages.
FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends aapt apksigner zipalign dalvik-exchange libandroid-23-java openjdk-17-jdk-headless zip && rm -rf /var/lib/apt/lists/*
