package com.wisaal.ring;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.Ringtone;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.util.Log;

/**
 * Foreground service that watches for an incoming call and rings.
 * Test harness only: it polls the server every few seconds instead of holding a socket,
 * so what it proves is the ring path (foreground service, full-screen notification,
 * ringtone, vibration) and not a production transport.
 */
public class RingService extends Service {
    private static final String TAG = "WisaalRing";
    private static final String CH = "wisaal_ring";
    private volatile boolean running = true;
    private Thread worker;
    private Ringtone ringtone;

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel c = new NotificationChannel(CH, "المكالمات الواردة", NotificationManager.IMPORTANCE_HIGH);
            c.setDescription("رنين المكالمات الواردة");
            c.setSound(null, null);
            nm.createNotificationChannel(c);
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "STOP".equals(intent.getAction())) { stopSelf(); return START_NOT_STICKY; }
        Notification n = baseNotification("وصال شغال", "مستني مكالمة واردة");
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(1, n);
        }
        if (worker == null) {
            worker = new Thread(this::loop, "wisaal-poll");
            worker.start();
        }
        return START_STICKY;
    }

    private Notification baseNotification(String title, String text) {
        PendingIntent pi = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class),
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CH) : new Notification.Builder(this);
        b.setContentTitle(title).setContentText(text)
                .setSmallIcon(R.drawable.ic_notify)
                .setContentIntent(pi)
                .setOngoing(true);
        return b.build();
    }

    private void loop() {
        SharedPreferences p = getSharedPreferences("wisaal", MODE_PRIVATE);
        String server = p.getString("server", "");
        String token = p.getString("token", "");
        long lastRing = 0;
        while (running) {
            try {
                String res = Api.get(server + "/api/ring/poll", token);
                if (res.contains("\"calls\":[{")) {
                    String id = Api.str(res, "id");
                    String from = Api.str(res, "from");
                    String fromName = Api.str(res, "fromName");
                    String fromPhone = Api.str(res, "fromPhone");
                    if (id != null && System.currentTimeMillis() - lastRing > 20000) {
                        lastRing = System.currentTimeMillis();
                        showIncoming(id, from, fromName == null ? "متصل" : fromName, fromPhone == null ? "" : fromPhone);
                    }
                }
            } catch (Exception e) {
                Log.w(TAG, "poll failed: " + e.getMessage());
            }
            try { Thread.sleep(3000); } catch (InterruptedException e) { return; }
        }
    }

    private void showIncoming(String callId, String fromId, String fromName, String fromPhone) {
        Uri sound = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
        ringtone = RingtoneManager.getRingtone(this, sound);
        if (ringtone != null) {
            if (Build.VERSION.SDK_INT >= 21) ringtone.setAudioAttributes(new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build());
            ringtone.play();
        }
        Intent full = new Intent(this, RingingActivity.class)
                .putExtra("callId", callId).putExtra("fromId", fromId).putExtra("fromName", fromName).putExtra("fromPhone", fromPhone)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent fsi = PendingIntent.getActivity(this, 2, full,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CH) : new Notification.Builder(this);
        b.setContentTitle(fromName).setContentText("مكالمة صوتية واردة")
                .setSmallIcon(R.drawable.ic_notify)
                .setPriority(Notification.PRIORITY_MAX)
                .setCategory(Notification.CATEGORY_CALL)
                .setFullScreenIntent(fsi, true)
                .setAutoCancel(true);
        getSystemService(NotificationManager.class).notify(2, b.build());
        try { startActivity(full); } catch (Exception ignored) { }
    }

    @Override public void onDestroy() {
        running = false;
        if (ringtone != null && ringtone.isPlaying()) ringtone.stop();
        if (worker != null) worker.interrupt();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
