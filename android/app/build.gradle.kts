plugins {
    id("com.android.application")
}

android {
    namespace = "app.whatshit"
    compileSdk = 36

    defaultConfig {
        applicationId = "app.whatshit"
        minSdk = 26
        targetSdk = 34
        versionCode = 11
        versionName = "1.7.0"
    }

    // Fixed signing, so a new version can simply be installed over the old one (your server address is kept).
    // The key is never in the repository: it comes from environment variables (see android/README.md). Without a key the
    // release build is signed with the debug key, which is fine for trying it out.
    val keystorePath = System.getenv("ANDROID_KEYSTORE_FILE")
    signingConfigs {
        if (!keystorePath.isNullOrBlank() && file(keystorePath).exists()) {
            create("release") {
                storeFile = file(keystorePath)
                storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = System.getenv("ANDROID_KEY_ALIAS")
                keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    lint {
        checkReleaseBuilds = false
        abortOnError = false
    }
}
