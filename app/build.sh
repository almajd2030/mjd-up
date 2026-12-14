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
CA="${WISAAL_CA:-$ROOT/data/tls/ca.pem}"
if [ ! -f "$CA" ]; then echo "missing CA file: $CA"; exit 1; fi
cp "$CA" "$ROOT/app/res/raw/wisaal_ca.pem"
echo "trusting CA: $CA"
openssl x509 -in "$CA" -noout -fingerprint -sha256 | sed 's/^/  /'
OUT="$ROOT/build/app"
rm -rf $OUT; mkdir -p $OUT/classes $OUT/gen
$BT/aapt2 compile --dir app/res -o $OUT/res.zip
$BT/aapt2 link -o $OUT/base.apk -I $AJ --manifest app/AndroidManifest.xml $OUT/res.zip \
  --java $OUT/gen --min-sdk-version 24 --target-sdk-version 34 --version-code 1 --version-name 0.1
javac -encoding UTF-8 --release 8 -classpath $AJ -d $OUT/classes \
  $(find app/java -name '*.java') $(find $OUT/gen -name '*.java')
$BT/d8 --lib $AJ --min-api 24 --output $OUT $(find $OUT/classes -name '*.class')
cp $OUT/base.apk $OUT/unsigned.apk
(cd $OUT && zip -q -j unsigned.apk classes.dex)
$BT/zipalign -f 4 $OUT/unsigned.apk $OUT/aligned.apk
mkdir -p "$ROOT/build"
if [ ! -f "$ROOT/build/test.jks" ]; then
  keytool -genkeypair -keystore "$ROOT/build/test.jks" -alias wisaal -storepass wisaal123 -keypass wisaal123 \
    -dname "CN=Wisaal Test Harness" -keyalg RSA -keysize 2048 -validity 10000 >/dev/null 2>&1
  echo "created throwaway test keystore (not shipped)"
fi
$BT/apksigner sign --ks "$ROOT/build/test.jks" --ks-pass pass:wisaal123 --key-pass pass:wisaal123 \
  --out "$ROOT/build/wisaal-app-0.1.apk" $OUT/aligned.apk
$BT/apksigner verify "$ROOT/build/wisaal-app-0.1.apk" && echo "signature ok"
$BT/aapt2 dump badging "$ROOT/build/wisaal-app-0.1.apk" | head -12
unzip -l "$ROOT/build/wisaal-app-0.1.apk" | grep -E "wisaal_ca|ic_launcher|classes.dex|res/xml"
