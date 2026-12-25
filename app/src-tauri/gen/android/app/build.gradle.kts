import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
    id("com.chaquo.python")
}

// The release key stays outside the repository: its properties file (storeFile, storePassword,
// keyAlias, keyPassword) is named by TOOLSHED_ANDROID_SIGNING, else looked for in
// ~/.toolshed-android-signing/keystore.properties. Without it the release APK is unsigned.
val signingFile = file(System.getenv("TOOLSHED_ANDROID_SIGNING")
    ?: "${System.getProperty("user.home")}/.toolshed-android-signing/keystore.properties")
val signingProperties = Properties().apply {
    if (signingFile.exists()) signingFile.inputStream().use { load(it) }
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

android {
    compileSdk = 36
    namespace = "dev.musicencoder.app"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "dev.musicencoder.app"
        // AAudio (the player's output) and the notification channels need Android 8.
        minSdk = 26
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    signingConfigs {
        if (signingProperties.getProperty("storeFile") != null) {
            create("release") {
                storeFile = file(signingProperties.getProperty("storeFile"))
                storePassword = signingProperties.getProperty("storePassword")
                keyAlias = signingProperties.getProperty("keyAlias")
                keyPassword = signingProperties.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            signingConfigs.findByName("release")?.let { signingConfig = it }
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
    // libqjs.so is a program (QuickJS-NG, for yt-dlp): Android runs programs only from the
    // native library folder, so the native libraries are extracted on install.
    packaging {
        jniLibs {
            useLegacyPackaging = true
        }
    }
}

// Python (Chaquopy) exists for the 64-bit ABIs only: the template's 32-bit flavors are not built.
androidComponents {
    beforeVariants { variant ->
        if (variant.productFlavors.any { it.second == "arm" || it.second == "x86" }) variant.enable = false
    }
}

// The desktop engine's links code, as is (search, links, the fetch with yt-dlp), its analyses
// (describe.py) with engine/android/phone_compat in place of librosa, SciPy, pyloudnorm and
// soundfile, and the small module the plugin calls (src/main/python).
chaquopy {
    defaultConfig {
        version = "3.13"
        pip {
            // The engine's versions (engine/uv.lock).
            install("yt-dlp==2026.11.23")
            install("yt-dlp-ejs==0.8.0")
            install("certifi==2026.11.20")
            // The analyses: NumPy and the resampler librosa uses (Chaquopy's builds for Android).
            install("numpy==1.26.2")
            install("soxr==0.4.0")
        }
    }
    sourceSets {
        getByName("main") {
            srcDir("../../../../../engine/src")
            srcDir("../../../../../engine/android")
            include("toolshed_android.py", "music_encoder_engine/__init__.py", "music_encoder_engine/errors.py",
                "music_encoder_engine/links/**", "music_encoder_engine/describe.py", "phone_compat/**",
                // Play along, run as the desktop's CLI runs it.
                "music_encoder_engine/cli.py", "music_encoder_engine/progress.py", "music_encoder_engine/decode.py",
                "music_encoder_engine/storage.py",
                "music_encoder_engine/playalong/__init__.py", "music_encoder_engine/playalong/common.py",
                "music_encoder_engine/playalong/chords.py", "music_encoder_engine/playalong/sections.py",
                "music_encoder_engine/playalong/sheet.py",
                // The chord model's Python half (the network runs in Rust: sep/src/chordnet.rs).
                "music_encoder_engine/playalong/chordmodel.py", "music_encoder_engine/playalong/vendor/__init__.py",
                "music_encoder_engine/playalong/vendor/chordnet_spec.py", "music_encoder_engine/separation/__init__.py",
                "music_encoder_engine/separation/base.py", "music_encoder_engine/separation/weights.py",
                // The tabs (Basic Pitch's network runs in Rust: sep/src/basicpitch.rs) and the drum sheet.
                "music_encoder_engine/playalong/acoustic.py", "music_encoder_engine/playalong/ranking.py",
                "music_encoder_engine/playalong/tab.py", "music_encoder_engine/playalong/checks.py",
                "music_encoder_engine/playalong/transcribe.py",
                "music_encoder_engine/playalong/fretting.py", "music_encoder_engine/playalong/drums.py",
                "music_encoder_engine/playalong/vendor/basic_pitch/__init__.py",
                "music_encoder_engine/playalong/vendor/basic_pitch/notes.py",
                "music_encoder_engine/playalong/vendor/basic_pitch/LICENSE",
                "music_encoder_engine/playalong/vendor/basic_pitch/NOTICE",
                // The lyrics: lrclib.net and the word timing (no speech model on the phone).
                "music_encoder_engine/playalong/lyrics.py", "music_encoder_engine/playalong/lrc.py",
                "music_encoder_engine/playalong/wordtimes.py",
                // The Fix menu's less bleed, undo and reset (phone_compat/torch.py for its spectrograms).
                "music_encoder_engine/rework.py")
        }
    }
}

// QuickJS-NG for yt-dlp, built with the NDK from a pinned, checked source (quickjs/).
val quickJsAbis = ((findProperty("abiList") as? String)?.split(',') ?: listOf("arm64-v8a", "x86_64"))
    .filter { it == "arm64-v8a" || it == "x86_64" }
val buildQuickJs = tasks.register<Exec>("buildQuickJs") {
    val ndk = System.getenv("NDK_HOME") ?: error("NDK_HOME is not set")
    val python = if (System.getProperty("os.name").startsWith("Windows")) listOf("py", "-3") else listOf("python3")
    commandLine(python + listOf(file("../quickjs/build_quickjs.py").path, "--ndk", ndk, "--out", file("src/main/jniLibs").path) +
        quickJsAbis.flatMap { listOf("--abi", it) })
}
tasks.named("preBuild") { dependsOn(buildQuickJs) }

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    // ONNX Runtime's libonnxruntime.so, which the Rust core loads by name (toolshed-sep).
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.32.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
