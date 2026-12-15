package app.fitnesscoach.mobile.running;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.DatabaseUtils;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;

final class RunStore extends SQLiteOpenHelper {
    private static final int MAX_ROUTE_BYTES = 16 * 1024 * 1024;
    private final File routes;

    RunStore(Context context) {
        super(context, new File(context.getNoBackupFilesDir(), "fitness-run.sqlite").getPath(), null, 1);
        setWriteAheadLoggingEnabled(false);
        routes = new File(context.getNoBackupFilesDir(), "fitness-run-routes");
    }

    @Override
    public void onConfigure(SQLiteDatabase db) {
        db.setForeignKeyConstraintsEnabled(true);
        // This pragma returns a row. Android rejects a result set from execSQL.
        DatabaseUtils.longForQuery(db, "PRAGMA secure_delete = ON", null);
    }

    @Override
    public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE sessions (owner TEXT PRIMARY KEY NOT NULL, id TEXT NOT NULL, state TEXT NOT NULL,"
            + " started_at INTEGER NOT NULL, ended_at INTEGER, elapsed INTEGER NOT NULL, segment INTEGER NOT NULL,"
            + " point_count INTEGER NOT NULL, interrupted INTEGER NOT NULL)");
        db.execSQL("CREATE TABLE points (owner TEXT NOT NULL REFERENCES sessions(owner) ON DELETE CASCADE,"
            + " position INTEGER NOT NULL, lat REAL NOT NULL, lon REAL NOT NULL, accuracy REAL NOT NULL,"
            + " elapsed INTEGER NOT NULL, segment INTEGER NOT NULL, speed REAL, PRIMARY KEY (owner, position))");
    }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        throw new IllegalStateException("Unsupported running storage version");
    }

    RunState.Session findSession(String owner) {
        try (Cursor row = getWritableDatabase().rawQuery("SELECT id,state,started_at,ended_at,elapsed,segment,point_count,"
            + "interrupted FROM sessions WHERE owner=?", new String[] {owner})) {
            if (!row.moveToFirst()) return null;
            return new RunState.Session(owner, row.getString(0), row.getString(1), row.getLong(2),
                row.isNull(3) ? null : row.getLong(3), row.getLong(4), row.getInt(5), row.getInt(6), row.getInt(7) != 0);
        }
    }

    void start(RunState.Session session, RunState.Fix firstFix) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            ContentValues values = sessionValues(session);
            values.put("owner", session.owner());
            values.put("id", session.id());
            db.insertOrThrow("sessions", null, values);
            insertPoint(db, session, firstFix, 0);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    void update(RunState.Session session) {
        update(getWritableDatabase(), session);
    }

    void append(RunState.Session session, RunState.Fix fix, long time) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            insertPoint(db, session, fix, time);
            update(db, session);
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
    }

    JSONArray points(RunState.Session session, int offset) {
        JSONArray points = new JSONArray();
        if (offset == session.count()) return points;
        try (Cursor rows = getWritableDatabase().rawQuery("SELECT lat,lon,accuracy,elapsed,segment,speed"
            + " FROM points WHERE owner=? AND position>=? ORDER BY position LIMIT 1000",
            new String[] {session.owner(), Integer.toString(offset)})) {
            while (rows.moveToNext()) {
                JSObject point = new JSObject().put("lat", rows.getDouble(0)).put("lon", rows.getDouble(1))
                    .put("accuracy", rows.getDouble(2)).put("t", rows.getLong(3)).put("segment", rows.getInt(4));
                if (!rows.isNull(5)) point.put("speed", rows.getDouble(5));
                points.put(point);
            }
        }
        return points;
    }

    void clear(RunState.Session session) {
        getWritableDatabase().delete("sessions", "owner=? AND id=?", new String[] {session.owner(), session.id()});
    }

    void saveRoute(String owner, String id, String data) throws IOException {
        if (data.length() > MAX_ROUTE_BYTES) throw new IOException();
        byte[] bytes = data.getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_ROUTE_BYTES) throw new IOException();
        File route = route(owner, id);
        File directory = route.getParentFile();
        if (directory == null || (!directory.isDirectory() && !directory.mkdirs())) throw new IOException();
        File pending = pendingRoute(route);
        try {
            try (FileOutputStream stream = new FileOutputStream(pending)) {
                stream.write(bytes);
                stream.getFD().sync();
            }
            if (!pending.renameTo(route)) throw new IOException();
        } finally {
            pending.delete();
        }
    }

    String loadRoute(String owner, String id) throws IOException {
        File route = route(owner, id);
        if (!route.exists()) return null;
        try (FileInputStream stream = new FileInputStream(route); ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int size;
            while ((size = stream.read(buffer)) != -1) {
                if (bytes.size() + size > MAX_ROUTE_BYTES) throw new IOException();
                bytes.write(buffer, 0, size);
            }
            return bytes.toString(StandardCharsets.UTF_8.name());
        }
    }

    void deleteRoute(String owner, String id) throws IOException {
        File route = route(owner, id);
        File pending = pendingRoute(route);
        if (pending.exists() && !pending.delete()) throw new IOException();
        if (route.exists() && !route.delete()) throw new IOException();
    }

    private File route(String owner, String id) {
        return new File(new File(routes, owner), id + ".json");
    }

    private static File pendingRoute(File route) {
        return new File(route.getPath() + ".new");
    }

    private static void update(SQLiteDatabase db, RunState.Session session) {
        int changed = db.update("sessions", sessionValues(session), "owner=? AND id=?",
            new String[] {session.owner(), session.id()});
        if (changed != 1) throw new IllegalStateException("Running session is missing");
    }

    private static ContentValues sessionValues(RunState.Session session) {
        ContentValues values = new ContentValues();
        values.put("state", session.state());
        values.put("started_at", session.startedAt());
        if (session.endedAt() == null) values.putNull("ended_at");
        else values.put("ended_at", session.endedAt());
        values.put("elapsed", session.elapsed());
        values.put("segment", session.segment());
        values.put("point_count", session.count());
        values.put("interrupted", session.interrupted() ? 1 : 0);
        return values;
    }

    private static void insertPoint(SQLiteDatabase db, RunState.Session session, RunState.Fix fix, long time) {
        ContentValues values = new ContentValues();
        values.put("owner", session.owner());
        values.put("position", session.count() - 1);
        values.put("lat", fix.lat());
        values.put("lon", fix.lon());
        values.put("accuracy", fix.accuracy());
        values.put("elapsed", time);
        values.put("segment", session.segment());
        values.put("speed", fix.speed());
        db.insertOrThrow("points", null, values);
    }
}
