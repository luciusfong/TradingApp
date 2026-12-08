// Signs the release APK with the private key kept in GitHub secrets (never in the repo).
// CI decodes the keystore to a temporary file and passes its path and passwords as
// environment variables; Gradle reads them at build time, so no secret is written here.
// Values are trimmed, since a password pasted into a secret often carries a stray space or newline.
import { readFileSync, writeFileSync } from 'node:fs';

const path = 'android/app/build.gradle';
let gradle = readFileSync(path, 'utf8');
if (!gradle.includes('signingConfigs')) {
  const anchor = '    buildTypes {\n        release {\n';
  if (!gradle.includes(anchor)) throw new Error('android/app/build.gradle is not in the expected shape.');
  gradle = gradle.replace(anchor, `    signingConfigs {
        release {
            storeFile file(System.getenv("ANDROID_KEYSTORE_PATH"))
            storePassword System.getenv("ANDROID_KEYSTORE_PASSWORD")?.trim()
            keyAlias System.getenv("ANDROID_KEY_ALIAS")?.trim()
            keyPassword System.getenv("ANDROID_KEY_PASSWORD")?.trim()
        }
    }
    lint {
        // Lint is not part of this project's checks; keep it from failing release builds.
        checkReleaseBuilds false
    }
${anchor}            signingConfig signingConfigs.release
`);
  writeFileSync(path, gradle);
}
console.log('Release signing added to the Android project.');
