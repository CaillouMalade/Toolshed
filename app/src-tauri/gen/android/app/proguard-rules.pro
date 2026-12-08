# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# Uncomment this to preserve the line number information for
# debugging stack traces.
#-keepattributes SourceFile,LineNumberTable

# If you keep the line number information, uncomment this to
# hide the original source file name.
#-renamesourcefileattribute SourceFile
# The page calls these by name (window.ToolshedAndroid, src/mobile/android.ts).
-keepclassmembers class dev.musicencoder.app.MainActivity$Bridge {
    @android.webkit.JavascriptInterface <methods>;
}
# The Rust core exports Java_dev_musicencoder_app_RustBridge_*: the class and its natives keep their names.
-keep class dev.musicencoder.app.RustBridge {
    native <methods>;
}
# Python calls the fetch's progress object by name (toolshed_android.py).
-keepclassmembers class dev.musicencoder.app.ToolshedPlugin$Fetch {
    public void update(double, java.lang.String);
}
