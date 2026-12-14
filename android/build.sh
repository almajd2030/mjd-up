#!/bin/bash
set -e
set -o pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
SDK="${ANDROID_SDK:-$ROOT/build/toolchain/sdk}"
BT=$SDK/build-tools/34.0.0
AJ=$SDK/platforms/android-34/android.jar
export JAVA_HOME="${JAVA_HOME:-$(ls -d "$ROOT"/build/toolchain/jdk-* 2>/dev/null | head -1)}"
export PATH=$JAVA_HOME/bin:$PATH

if [ ! -x "$BT/aapt2" ] || [ ! -f "$AJ" ]; then
  echo "Android SDK not found at: $SDK"
  echo "Set ANDROID_SDK to a SDK with build-tools;34.0.0 and platforms;android-34, and JAVA_HOME to a JDK 17."
  echo "This is only needed to build the APK. Running the server needs neither."
  exit 1
fi
if ! command -v javac >/dev/null 2>&1; then
  echo "javac not found: set JAVA_HOME to a JDK 17."; exit 1
fi
OUT="$ROOT/build/apk"
rm -rf $OUT; mkdir -p $OUT/classes $OUT/gen
echo "== aapt2 compile"
$BT/aapt2 compile --dir android/res -o $OUT/res.zip
echo "== aapt2 link"
$BT/aapt2 link -o $OUT/base.apk -I $AJ --manifest android/AndroidManifest.xml $OUT/res.zip \
  --java $OUT/gen --min-sdk-version 24 --target-sdk-version 34 --version-code 1 --version-name 0.1
echo "== javac"
javac -encoding UTF-8 --release 8 -classpath $AJ -d $OUT/classes \
  $(find android/java -name '*.java') $(find $OUT/gen -name '*.java') 2>&1 | grep -v "^Note:" || true
echo "== d8"
$BT/d8 --lib $AJ --min-api 24 --output $OUT $(find $OUT/classes -name '*.class')
echo "== package"
cp $OUT/base.apk $OUT/unsigned.apk
(cd $OUT && zip -q -j unsigned.apk classes.dex)
$BT/zipalign -f 4 $OUT/unsigned.apk $OUT/aligned.apk
if [ ! -f $OUT/test.jks ]; then
  keytool -genkeypair -keystore $OUT/test.jks -alias wisaal -storepass wisaal123 -keypass wisaal123 \
    -dname "CN=Wisaal Test Harness" -keyalg RSA -keysize 2048 -validity 10000 >/dev/null 2>&1
fi
$BT/apksigner sign --ks $OUT/test.jks --ks-pass pass:wisaal123 --key-pass pass:wisaal123 \
  --out "$ROOT/build/wisaal-ring-test.apk" $OUT/aligned.apk
echo "== verify"
$BT/apksigner verify --print-certs "$ROOT/build/wisaal-ring-test.apk" | head -4
$BT/aapt2 dump badging "$ROOT/build/wisaal-ring-test.apk" | head -8
ls -la "$ROOT/build/wisaal-ring-test.apk"
