param(
  [Parameter(Mandatory = $true)][string]$JavaHome,
  [Parameter(Mandatory = $true)][string]$AndroidSdk,
  [string]$GradleCache,
  [ValidateSet('arm64-v8a', 'x86_64')][string]$Architecture = 'arm64-v8a',
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'

# Windows PowerShell 5 treats redirected error output of a program as a failure under 'Stop'.
# Programs run through this helper are judged by their exit code instead.
function Invoke-Program([scriptblock]$Command) {
  $ErrorActionPreference = 'Continue'
  & $Command
}

$workspace = Split-Path -Parent $PSScriptRoot
$mobile = Join-Path $workspace 'apps/mobile'
$logDirectory = Join-Path $workspace '.tmp/android-device'
$java = Join-Path $JavaHome 'bin/java.exe'
$adb = Join-Path $AndroidSdk 'platform-tools/adb.exe'
if (!(Test-Path -LiteralPath $java) -or !(Test-Path -LiteralPath $adb)) {
  throw 'Provide installed Java and Android SDK directories containing java.exe and platform-tools/adb.exe.'
}
if (!(Test-Path -LiteralPath (Join-Path $workspace 'node_modules'))) {
  throw 'Run pnpm install --frozen-lockfile from the repository root first.'
}
$nodeVersion = & node --version
if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v24\.') { throw 'Use the project Node 24 runtime.' }
$javaVersion = (Invoke-Program { & $java -version 2>&1 } | Out-String)
if ($javaVersion -notmatch 'version "21\.') { throw 'Use JDK 21 for this tested Android build path.' }

# Settings apply only to this PowerShell process; do not change Windows user/system settings.
$saved = @{}
foreach ($name in @('JAVA_HOME', 'ANDROID_HOME', 'ANDROID_SDK_ROOT', 'GRADLE_USER_HOME', 'PATH', 'CI')) {
  $saved[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}
try {
  $env:JAVA_HOME = (Resolve-Path -LiteralPath $JavaHome).Path
  $env:ANDROID_HOME = (Resolve-Path -LiteralPath $AndroidSdk).Path
  $env:ANDROID_SDK_ROOT = $env:ANDROID_HOME
  $env:PATH = (Join-Path $env:JAVA_HOME 'bin') + ';' + $env:PATH
  $env:CI = '1'
  if ($GradleCache) { $env:GRADLE_USER_HOME = [IO.Path]::GetFullPath($GradleCache) }
  New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
  Write-Output "Node $nodeVersion; JDK 21; Android $Architecture debug build"
  & $adb devices
  if ($CheckOnly) { return }

  Push-Location $mobile
  $configPath = Join-Path $mobile 'app.json'
  $originalConfig = [IO.File]::ReadAllBytes($configPath)
  try {
    Invoke-Program { & pnpm exec expo prebuild --platform android --no-install *> (Join-Path $logDirectory 'prebuild.log') }
    if ($LASTEXITCODE -ne 0) { throw 'Expo prebuild failed; inspect .tmp/android-device/prebuild.log.' }
  } finally {
    # Plugins may normalize permissions in app.json while generating the native manifest.
    # Preserve the reviewed source bytes; generated native permissions stay in android/.
    [IO.File]::WriteAllBytes($configPath, $originalConfig)
    Pop-Location
  }
  & node (Join-Path $workspace 'scripts/android-debug-trust.mjs')
  if ($LASTEXITCODE -ne 0) { throw 'Debug-only local CA setup failed.' }

  Push-Location (Join-Path $mobile 'android')
  try {
    Invoke-Program { & .\gradlew.bat :app:assembleDebug "-PreactNativeArchitectures=$Architecture" --max-workers=1 --no-daemon '-Dorg.gradle.jvmargs=-Xmx1536m -XX:MaxMetaspaceSize=1024m -XX:ActiveProcessorCount=2' '-Pkotlin.compiler.execution.strategy=in-process' "-Dcircleup.cmakeRoot=$(Join-Path $workspace '.tmp/android-cxx')" -I (Join-Path $workspace 'scripts/android-cmake-paths.gradle') *> (Join-Path $logDirectory 'gradle.log') }
    if ($LASTEXITCODE -ne 0) { throw 'Native Android build failed; inspect .tmp/android-device/gradle.log.' }
  } finally { Pop-Location }

  $apk = Join-Path $mobile 'android/app/build/outputs/apk/debug/app-debug.apk'
  if (!(Test-Path -LiteralPath $apk)) { throw 'Gradle did not produce the expected debug APK.' }
  $copy = Join-Path $logDirectory 'circleup-debug.apk'
  Copy-Item -LiteralPath $apk -Destination $copy
  Get-FileHash -LiteralPath $copy -Algorithm SHA256
  Write-Output 'Debug APK created. Installation, gateway connectivity and physical-phone acceptance are separate steps.'
} finally {
  foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name, $saved[$name], 'Process') }
}
