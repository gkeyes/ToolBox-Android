pluginManagement {
    repositories {
        google()
        // Google Cloud's Maven Central mirror reduces direct Central requests in CI.
        // Keep Central as a fallback for artifacts not yet mirrored.
        if (System.getenv("CI") == "true") {
            maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2/") }
        }
        mavenCentral()
        gradlePluginPortal()
    }
}

dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        // Google Cloud's Maven Central mirror reduces direct Central requests in CI.
        // Keep Central as a fallback for artifacts not yet mirrored.
        if (System.getenv("CI") == "true") {
            maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2/") }
        }
        mavenCentral()
    }
}

rootProject.name = "ToolBox"

include(
    ":app",
    ":core-ui",
    ":core-data",
    ":tool-package",
    ":tool-runtime",
    ":tool-api",
)
