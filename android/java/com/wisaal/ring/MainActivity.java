package com.wisaal.ring;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** Sign in once, then keep the ring service running. This build tests ringing only. */
public class MainActivity extends Activity {
    private EditText server, phone, password;
    private TextView status;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        SharedPreferences p = getSharedPreferences("wisaal", MODE_PRIVATE);
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, pad, pad, pad);
        root.setBackgroundColor(Color.parseColor("#0B1220"));

        TextView title = new TextView(this);
        title.setText("MJD Up — اختبار الرنين");
        title.setTextSize(22);
        title.setTextColor(Color.parseColor("#EEF2FF"));
        root.addView(title);

        TextView note = new TextView(this);
        note.setText("النسخة دي بتختبر حاجة واحدة بس: هل المكالمة بترن والتطبيق في الخلفية أو الشاشة مقفولة. "
                + "مفيش رسايل ولا مكالمات جوه التطبيق هنا. بيانات تجريبية بس.");
        note.setTextColor(Color.parseColor("#93A1BF"));
        note.setTextSize(13);
        root.addView(note);

        server = field(root, "عنوان السيرفر", p.getString("server", "http://192.168.1.10:8791"), InputType.TYPE_TEXT_VARIATION_URI);
        phone = field(root, "رقمك بمفتاح الدولة", p.getString("phone", "+201000000001"), InputType.TYPE_CLASS_PHONE);
        password = field(root, "كلمة السر", "", InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);

        Button login = button(root, "دخول وتشغيل الرنين");
        login.setOnClickListener(v -> doLogin());
        Button start = button(root, "تشغيل خدمة الرنين");
        start.setOnClickListener(v -> startRing());
        Button stop = button(root, "إيقاف الخدمة");
        stop.setOnClickListener(v -> {
            stopService(new Intent(this, RingService.class));
            status.setText("الخدمة متوقفة");
        });

        status = new TextView(this);
        status.setTextColor(Color.parseColor("#22D3EE"));
        status.setTextSize(13);
        status.setPadding(0, pad / 2, 0, 0);
        status.setText(p.contains("token") ? "مسجل بالفعل — الخدمة جاهزة للتشغيل" : "سجّل الدخول الأول");
        root.addView(status);

        setContentView(root);
        askNotifications();
    }

    private EditText field(LinearLayout root, String hint, String value, int inputType) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setText(value);
        e.setInputType(inputType);
        e.setTextColor(Color.parseColor("#EEF2FF"));
        e.setHintTextColor(Color.parseColor("#6C7A99"));
        root.addView(e, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return e;
    }

    private Button button(LinearLayout root, String text) {
        Button b = new Button(this);
        b.setText(text);
        b.setAllCaps(false);
        root.addView(b, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return b;
    }

    private void askNotifications() {
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
        }
    }

    private void doLogin() {
        final String s = server.getText().toString().trim().replaceAll("/$", "");
        final String ph = phone.getText().toString().trim();
        final String pw = password.getText().toString();
        status.setText("بجرب الدخول…");
        new Thread(() -> {
            try {
                String body = "{\"phone\":\"" + ph + "\",\"password\":\"" + pw + "\"}";
                String res = Api.post(s + "/api/login", body, null);
                String token = Api.str(res, "token");
                if (token == null) throw new Exception("no token in response");
                getSharedPreferences("wisaal", MODE_PRIVATE).edit()
                        .putString("server", s).putString("phone", ph).putString("token", token).apply();
                runOnUiThread(() -> { status.setText("تم الدخول — الخدمة هتبدأ"); startRing(); });
            } catch (Exception e) {
                runOnUiThread(() -> status.setText("فشل الدخول: " + e.getMessage()));
            }
        }).start();
    }

    private void startRing() {
        Intent i = new Intent(this, RingService.class);
        i.setAction("START");
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(i); else startService(i);
        status.setText("خدمة الرنين شغالة — اقفل الشاشة وجرب تتصل من الموبايل التاني");
        Toast.makeText(this, "خدمة الرنين شغالة", Toast.LENGTH_SHORT).show();
    }
}
