package com.wisaal.ring;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Full-screen incoming call. Answer opens the web app, which re-joins the call; decline tells the server. */
public class RingingActivity extends Activity {
    private String callId, fromId, fromName;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        callId = getIntent().getStringExtra("callId");
        fromId = getIntent().getStringExtra("fromId");
        fromName = getIntent().getStringExtra("fromName");
        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(pad, pad, pad, pad);
        root.setBackgroundColor(Color.parseColor("#04060C"));

        TextView who = new TextView(this);
        who.setText(fromName == null ? "متصل" : fromName);
        who.setTextSize(28);
        who.setTextColor(Color.parseColor("#EEF2FF"));
        who.setGravity(Gravity.CENTER);
        root.addView(who);

        TextView num = new TextView(this);
        num.setText(getIntent().getStringExtra("fromPhone") == null ? "" : getIntent().getStringExtra("fromPhone"));
        num.setTextSize(15);
        num.setTextColor(Color.parseColor("#93A1BF"));
        num.setGravity(Gravity.CENTER);
        root.addView(num);

        TextView sub = new TextView(this);
        sub.setText("مكالمة صوتية واردة");
        sub.setTextColor(Color.parseColor("#93A1BF"));
        sub.setGravity(Gravity.CENTER);
        sub.setPadding(0, 0, 0, pad);
        root.addView(sub);

        Button answer = new Button(this);
        answer.setText("رد");
        answer.setAllCaps(false);
        answer.setOnClickListener(v -> answer());
        root.addView(answer);

        Button decline = new Button(this);
        decline.setText("رفض");
        decline.setAllCaps(false);
        decline.setOnClickListener(v -> decline());
        root.addView(decline);

        setContentView(root);
    }

    private void answer() {
        SharedPreferences p = getSharedPreferences("wisaal", MODE_PRIVATE);
        String url = p.getString("server", "");
        String token = p.getString("token", "");
        Intent i = new Intent(Intent.ACTION_VIEW, Uri.parse(url + "/?call=" + callId + "&from=" + fromId + "&token=" + token));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try { startActivity(i); } catch (Exception ignored) { }
        finish();
    }

    private void decline() {
        SharedPreferences p = getSharedPreferences("wisaal", MODE_PRIVATE);
        final String server = p.getString("server", "");
        final String token = p.getString("token", "");
        new Thread(() -> {
            try { Api.post(server + "/api/ring/decline", "{\"callId\":\"" + callId + "\"}", token); } catch (Exception ignored) { }
        }).start();
        finish();
    }
}
