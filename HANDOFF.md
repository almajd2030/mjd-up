# وصال — حزمة تجربة خاصة

نسخة تجربة خاصة، بيانات وهمية بس، مفيش نشر ولا حسابات ولا دفع.

## اللي اتعمل والتجربة بتاعته

| الجزء | الحالة |
|---|---|
| الشات (رسايل، فويس، فيديو، مجموعات، مكالمة صوتية) | متجرب آليًا في متصفح حقيقي: 30 فحص ناجح، على HTTP وعلى HTTPS |
| تطبيق أندرويد (com.wisaal.app) | اتبنى واتوقّع واتفحص محتواه — لسه ما اشتغلش على موبايل حقيقي |
| الرنين والشاشة مقفولة | متجربش خالص. فيه هارنس منفصل داخلي بس، ومش هو التطبيق |

## اللي محتاج جهاز

1. كمبيوتر على نفس شبكة الواي فاي (لينكس أو ماك، أو ويندوز من خلال WSL) وعليه Node.js 18 أو أحدث.
2. موبايل أندرويد واحد للتطبيق، وموبايل تاني (أو المتصفح على الكمبيوتر) للحساب التاني.

## الخطوات

    # 0. مرة واحدة: نصّب الحزم
    npm install

    # 0.1 إعداد الأدمن محليًا (السيرفر مش بيقبل أي تسجيل قبل الخطوة دي)
    node tools/provision-admin.js --data data --phone +201000000099 --name Admin --password 'كلمة-سر-طويلة'

    # 1. على الكمبيوتر: شهادة محلية للسيرفر (المفتاح الخاص مايسيبش الجهاز)
    bash tools/make-certs.sh

    # 2. ابعتها لي: سطر البصمة بس أو ملف ca.pem (مفيش أي مفتاح خاص)
    #    أنا هعيد بناء التطبيق على الشهادة دي وأرجّعه

    # 3. شغّل السيرفر
    PORT=8443 node server/index.js

    # 4. ثبّت التطبيق اللي هيرجعلك، واكتب عنوان السيرفر زي https://192.168.1.10:8443

## ليه محتاج خطوة إعادة بناء

التطبيق بيوثق في شهادة السيرفر اللي اتبنى عليها. لو الكمبيوتر عمل شهادة جديدة، التطبيق القديم مش هيتصل
بيه. عشان كده بنبعت الشهادة العامة (ca.pem) بس، وأنا بعيد بناء التطبيق عليها. المفتاح الخاص بيفضل
على الكمبيوتر ومش بيتنقل ولا بيتبعت. التحقق من الشهادة شغال عادي، مش متعطل.

## اللي مش موجود في الحزمة

مفيش مفاتيح خاصة، مفيش كلمات سر، مفيش بيانات حقيقية، مفيش صور أو رسايل من أي حد.

---

# Engineering notes (English)

## What is proven, and how
- Messaging, voice notes, video, groups, private-chat enforcement, media access, push fan-out
  membership, WebRTC call with audio in both directions: `node tests/e2e.js` (30 checks) against
  http and against https.
- TLS: `curl --cacert data/tls/ca.pem https://127.0.0.1:8443/api/health` returns 200; without the CA
  it fails (curl exit 60). Validation is never disabled.
- APKs: built with JDK 17 + build-tools 34, signed with a throwaway test key, manifests inspected
  with apkanalyzer. `com.wisaal.app` has usesCleartextTraffic=false and a networkSecurityConfig that
  trusts only the packaged CA plus the system store.

## What is NOT proven
- Nothing has run on a physical Android device. No emulator is available on the build machine
  (no /dev/kvm, no vmx/svm, 1 vCPU, ~1.7 GB RAM).
- Incoming-call ringing with the screen locked is untested. The `android/` ring harness polls the
  server every three seconds; it is internal evidence, not the app's transport, and it is not
  offered for install.
- Push delivery to a real phone screen is unverified (headless subscriptions are not backed by a
  live client).

## The CA pairing gap, stated plainly
A fixed APK that trusts CA-A cannot talk to a server presenting a certificate from CA-B. Since the
CA private key must stay on the PC that runs the server, the app has to be rebuilt against that
PC's public CA. `WISAAL_CA=/path/to/ca.pem bash app/build.sh` does exactly that and prints the CA
fingerprint it embedded. Verified by generating a fresh CA, rebuilding, and comparing the
fingerprint inside the APK with the CA file: they matched.

## Reproduce a build
    npm install
    node tools/provision-admin.js --data data --phone +201000000099 --name Admin --password 'a-long-password'
    bash tools/make-certs.sh
    PORT=8443 node server/index.js
    BASE=https://127.0.0.1:8443 node tests/e2e.js
    WISAAL_CA=data/tls/ca.pem bash app/build.sh
    bash android/build.sh
Requires: Node 18+, openssl, JDK 17, Android build-tools 34 and platform 34 (no Gradle needed).
