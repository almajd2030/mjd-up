package com.wisaal.app;

import android.Manifest;
import android.app.Activity;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.text.InputType;
import android.view.Gravity;
import android.view.ViewGroup;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/**
 * The private app: the Wisaal chat UI in a WebView, talking to a TLS server whose certificate is
 * pinned to this app through network_security_config. No cleartext, no bypassed validation.
 */
public class MainActivity extends Activity {
    private WebView web;
    private SharedPreferences prefs;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        prefs = getSharedPreferences("wisaal", MODE_PRIVATE);
        askMediaPermissions();
        String url = prefs.getString("url", "");
        if (url.isEmpty()) showSetup(); else load(url);
    }

    private void askMediaPermissions() {
        if (Build.VERSION.SDK_INT < 23) return;
        java.util.List<String> need = new java.util.ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.RECORD_AUDIO);
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) need.add(Manifest.permission.CAMERA);
        if (!need.isEmpty()) requestPermissions(need.toArray(new String[0]), 7);
    }

    private void showSetup() {
        int pad = (int) (20 * getResources().getDisplayMetrics().density);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(pad, pad, pad, pad);
        root.setBackgroundColor(Color.parseColor("#070B14"));

        TextView t = new TextView(this);
        t.setText("عنوان السيرفر");
        t.setTextColor(Color.parseColor("#EEF2FF"));
        t.setTextSize(20);
        t.setGravity(Gravity.CENTER);
        root.addView(t);

        TextView note = new TextView(this);
        note.setText("مثال: https://192.168.1.10:8443\nالتطبيق بيقبل شهادة السيرفر المحلية بس.");
        note.setTextColor(Color.parseColor("#93A1BF"));
        note.setTextSize(12);
        note.setGravity(Gravity.CENTER);
        root.addView(note);

        final EditText url = new EditText(this);
        url.setHint("https://…");
        url.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        url.setTextColor(Color.parseColor("#EEF2FF"));
        root.addView(url, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Button go = new Button(this);
        go.setText("فتح");
        go.setAllCaps(false);
        go.setOnClickListener(v -> {
            String u = url.getText().toString().trim().replaceAll("/$", "");
            if (!u.startsWith("https://")) { url.setError("لازم يبدأ بـ https"); return; }
            prefs.edit().putString("url", u).apply();
            load(u);
        });
        root.addView(go);
        setContentView(root);
    }

    private void load(String url) {
        web = new WebView(this);
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        web.setWebViewClient(new WebViewClient());
        web.setWebChromeClient(new WebChromeClient() {
            @Override public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(() -> {
                    boolean audio = checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
                    boolean video = checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
                    java.util.List<String> grant = new java.util.ArrayList<>();
                    for (String r : request.getResources()) {
                        if (r.equals(PermissionRequest.RESOURCE_AUDIO_CAPTURE) && audio) grant.add(r);
                        if (r.equals(PermissionRequest.RESOURCE_VIDEO_CAPTURE) && video) grant.add(r);
                    }
                    if (grant.isEmpty()) request.deny(); else request.grant(grant.toArray(new String[0]));
                });
            }
        });
        if (Build.VERSION.SDK_INT >= 19) WebView.setWebContentsDebuggingEnabled(true);
        setContentView(web);
        web.loadUrl(url);
    }

    @Override public void onBackPressed() {
        if (web != null && web.canGoBack()) web.goBack(); else super.onBackPressed();
    }
}
