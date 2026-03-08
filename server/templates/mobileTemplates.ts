import { localPropertiesLine } from '../android/sdk';
import { slug, type ProjectTemplate } from './types';

const PKG_PATTERN = '^[A-Za-z_][A-Za-z0-9_]*(\\.[A-Za-z_][A-Za-z0-9_]*)+$';
const ident = (s: string) => { const t = s.toLowerCase().replace(/[^a-z0-9_]/g, ''); return !t ? 'app' : /^\d/.test(t) ? `a${t}` : t; };
const dartName = (n: string) => { const s = slug(n).replace(/-/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, ''); return /^[a-z]/.test(s) ? s : `app_${s || 'x'}`; };
const rnName = (n: string) => { const s = n.replace(/[^A-Za-z0-9]/g, ''); return /^[A-Za-z]/.test(s) ? s : `App${s}`; };

export const androidNativeTemplate: ProjectTemplate = {
  id: 'android-native',
  name: 'Android App (Kotlin, Gradle)',
  language: 'kotlin',
  category: 'Mobile',
  description: 'Native Android project: Gradle Kotlin DSL, Jetpack Compose or XML Views, ready for Run on device.',
  icon: 'android',
  entryFile: 'app/src/main/java/MainActivity.kt',
  postInitCmd: () => ({ cmd: 'gradle', args: ['wrapper', '--gradle-version', '8.9'] }),
  optionsSchema: [
    { id: 'packageName', label: 'Package name', type: 'text', default: 'com.example.app', pattern: PKG_PATTERN },
    { id: 'ui', label: 'UI toolkit', type: 'select', default: 'compose', options: [{ value: 'compose', label: 'Jetpack Compose' }, { value: 'views', label: 'XML Views (AppCompat + Material)' }] },
    { id: 'minSdk', label: 'Minimum SDK', type: 'select', default: '24', options: ['21', '24', '26', '28', '30'].map((v) => ({ value: v, label: `API ${v}` })) },
  ],
  files: (projectName, options = {}) => {
    const pkg = String(options.packageName || 'com.example.app');
    const compose = (options.ui || 'compose') === 'compose';
    const minSdk = String(options.minSdk || '24');
    const dir = `app/src/main/java/${pkg.replace(/\./g, '/')}`;
    const f: Record<string, string> = {
      'settings.gradle.kts': `pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "${projectName}"
include(":app")
`,
      'build.gradle.kts': `plugins {
    id("com.android.application") version "8.5.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.20" apply false
${compose ? '    id("org.jetbrains.kotlin.plugin.compose") version "2.0.20" apply false\n' : ''}}
`,
      'gradle.properties': `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
android.nonTransitiveRClass=true
kotlin.code.style=official
`,
      '.gitignore': `.gradle/\nbuild/\nlocal.properties\n*.iml\n.idea/\n.cxx/\n*.apk\n*.aab\n`,
      'app/proguard-rules.pro': `# Add project specific ProGuard rules here.\n`,
      'app/build.gradle.kts': `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
${compose ? '    id("org.jetbrains.kotlin.plugin.compose")\n' : ''}}

android {
    namespace = "${pkg}"
    compileSdk = 34

    defaultConfig {
        applicationId = "${pkg}"
        minSdk = ${minSdk}
        targetSdk = 34
        versionCode = 1
        versionName = "1.0"
    }
    buildTypes {
        release {
            isMinifyEnabled = false
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
${compose ? '    buildFeatures { compose = true }\n' : ''}}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
${compose
          ? `    implementation("androidx.activity:activity-compose:1.9.2")
    implementation(platform("androidx.compose:compose-bom:2024.09.00"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.material3:material3")
`
          : `    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.constraintlayout:constraintlayout:2.1.4")
`}}
`,
      'app/src/main/AndroidManifest.xml': `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:allowBackup="true"
        android:label="@string/app_name"
        android:supportsRtl="true"
        android:theme="@style/Theme.App">
        <activity android:name=".MainActivity" android:exported="true">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
      'app/src/main/res/values/strings.xml': `<resources>\n    <string name="app_name">${projectName}</string>\n</resources>\n`,
      'app/src/main/res/values/themes.xml': compose
        ? `<resources>\n    <style name="Theme.App" parent="android:Theme.Material.Light.NoActionBar" />\n</resources>\n`
        : `<resources>\n    <style name="Theme.App" parent="Theme.Material3.DayNight.NoActionBar" />\n</resources>\n`,
    };
    if (compose) {
      f[`${dir}/MainActivity.kt`] = `package ${pkg}

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { MaterialTheme { Surface(Modifier.fillMaxSize()) { Greeting() } } }
    }
}

@Composable
fun Greeting() {
    var count by remember { mutableIntStateOf(0) }
    Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
        Text("Hello from ${projectName}")
        Button(onClick = { count++ }) { Text("Clicked $count times") }
    }
}
`;
    } else {
      f[`${dir}/MainActivity.kt`] = `package ${pkg}

import android.os.Bundle
import androidx.appcompat.app.AppCompatActivity

class MainActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
    }
}
`;
      f['app/src/main/res/layout/activity_main.xml'] = `<?xml version="1.0" encoding="utf-8"?>
<androidx.constraintlayout.widget.ConstraintLayout xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:app="http://schemas.android.com/apk/res-auto"
    android:layout_width="match_parent"
    android:layout_height="match_parent">

    <TextView
        android:layout_width="wrap_content"
        android:layout_height="wrap_content"
        android:text="Hello from ${projectName}"
        app:layout_constraintBottom_toBottomOf="parent"
        app:layout_constraintEnd_toEndOf="parent"
        app:layout_constraintStart_toStartOf="parent"
        app:layout_constraintTop_toTopOf="parent" />
</androidx.constraintlayout.widget.ConstraintLayout>
`;
    }
    const sdk = localPropertiesLine();                       // detected on THIS machine, never hardcoded
    if (sdk) f['local.properties'] = `${sdk}\n`;
    return f;
  },
};

export const flutterTemplate: ProjectTemplate = {
  id: 'flutter-app',
  name: 'Flutter App',
  language: 'dart',
  category: 'Mobile',
  description: 'Generated by "flutter create" on your machine (needs the Flutter SDK on PATH).',
  icon: 'dart',
  entryFile: 'lib/main.dart',
  postInitFirst: true,
  postInitTimeoutMs: 600_000,
  optionsSchema: [
    { id: 'org', label: 'Organization (reverse domain)', type: 'text', default: 'com.example', pattern: PKG_PATTERN.replace(')+$', ')*$') },
    {
      id: 'platforms', label: 'Platforms', type: 'select', default: 'android', options: [
        { value: 'android', label: 'Android only' }, { value: 'android,ios', label: 'Android + iOS' },
        { value: 'android,ios,web', label: 'Android + iOS + Web' }, { value: 'android,ios,web,windows,linux,macos', label: 'All platforms' }]
    },
  ],
  files: () => ({}),
  postInitCmd: (_dir, o = {}) => ({ cmd: 'flutter', args: ['create', '--project-name', dartName(String(o.__name || 'app')), '--org', String(o.org || 'com.example'), '--platforms', String(o.platforms || 'android'), '.'] }),
};

export const reactNativeTemplate: ProjectTemplate = {
  id: 'react-native-app',
  name: 'React Native App (TypeScript)',
  language: 'typescript',
  category: 'Mobile',
  description: 'Generated by the official React Native CLI (needs Node.js; dependencies are installed with npm install afterwards).',
  icon: 'react',
  entryFile: 'App.tsx',
  postInitFirst: true,
  postInitTimeoutMs: 600_000,
  optionsSchema: [
    { id: 'packageName', label: 'Android package name', type: 'text', default: 'com.example.app', pattern: PKG_PATTERN },
  ],
  files: () => ({}),
  postInitCmd: (_dir, o = {}) => ({ cmd: 'npx', args: ['--yes', '@react-native-community/cli@latest', 'init', rnName(String(o.__name || 'App')), '--directory', '.', '--package-name', String(o.packageName || 'com.example.app'), '--skip-install', '--skip-git-init'] }),
};

export const MOBILE_TEMPLATES: ProjectTemplate[] = [androidNativeTemplate, flutterTemplate, reactNativeTemplate];