package app.fitnesscoach.mobile.planscreenshot;

import android.content.ContentResolver;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.BitmapRegionDecoder;
import android.graphics.Matrix;
import android.graphics.Rect;
import android.media.ExifInterface;
import android.net.Uri;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.google.android.gms.tasks.Tasks;
import com.google.mlkit.vision.common.InputImage;
import com.google.mlkit.vision.text.Text;
import com.google.mlkit.vision.text.TextRecognition;
import com.google.mlkit.vision.text.TextRecognizer;
import com.google.mlkit.vision.text.chinese.ChineseTextRecognizerOptions;
import java.io.IOException;
import java.io.InputStream;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutionException;
import java.util.function.BooleanSupplier;

final class ScreenshotText {
    private static final int TILE_HEIGHT = 1440;
    private static final int OVERLAP = 240;
    private static final int MAX_TILES = 30;
    private static final int MAX_WIDTH = 2160;
    private static final long MAX_PIXELS = 240_000_000L;

    private ScreenshotText() {}

    static final class ImageTooLarge extends IOException {}

    static JSArray recognize(ContentResolver resolver, Uri photo, BooleanSupplier cancelled)
        throws IOException, ExecutionException, InterruptedException {
        int orientation = readOrientation(resolver, photo);
        try (InputStream input = resolver.openInputStream(photo);
             TextRecognizer recognizer = TextRecognition.getClient(new ChineseTextRecognizerOptions.Builder().build())) {
            if (input == null) throw new IOException();
            BitmapRegionDecoder decoder = BitmapRegionDecoder.newInstance(input, false);
            if (decoder == null) throw new IOException();
            try {
                return recognizeTiles(decoder, orientation, recognizer, cancelled);
            } finally {
                decoder.recycle();
            }
        }
    }

    private static int readOrientation(ContentResolver resolver, Uri photo) throws IOException {
        try (InputStream input = resolver.openInputStream(photo)) {
            if (input == null) throw new IOException();
            try {
                return new ExifInterface(input).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL);
            } catch (IOException error) {
                return ExifInterface.ORIENTATION_NORMAL;
            }
        }
    }

    private static JSArray recognizeTiles(BitmapRegionDecoder decoder, int orientation, TextRecognizer recognizer, BooleanSupplier cancelled)
        throws IOException, ExecutionException, InterruptedException {
        int rawWidth = decoder.getWidth();
        int rawHeight = decoder.getHeight();
        boolean transposed = orientation >= ExifInterface.ORIENTATION_TRANSPOSE && orientation <= ExifInterface.ORIENTATION_ROTATE_270;
        int width = transposed ? rawHeight : rawWidth;
        int height = transposed ? rawWidth : rawHeight;
        if (width < 1 || height < 1 || (long) width * height > MAX_PIXELS) throw new ImageTooLarge();

        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inPreferredConfig = Bitmap.Config.ARGB_8888;
        options.inSampleSize = 1;
        while (width / options.inSampleSize > MAX_WIDTH) options.inSampleSize *= 2;
        int tileHeight = TILE_HEIGHT * options.inSampleSize;
        int stride = (TILE_HEIGHT - OVERLAP) * options.inSampleSize;
        if (height > (long) (MAX_TILES - 1) * stride + tileHeight) throw new ImageTooLarge();

        JSArray tiles = new JSArray();
        for (int top = 0; top < height; top += stride) {
            if (cancelled.getAsBoolean()) throw new CancellationException();
            int bottom = Math.min(height, top + tileHeight);
            Bitmap decoded = decoder.decodeRegion(region(rawWidth, rawHeight, orientation, top, bottom), options);
            if (decoded == null) throw new IOException();
            Bitmap bitmap = decoded;
            try {
                Matrix matrix = transform(orientation);
                if (!matrix.isIdentity()) {
                    bitmap = Bitmap.createBitmap(decoded, 0, 0, decoded.getWidth(), decoded.getHeight(), matrix, false);
                }
                Text result = Tasks.await(recognizer.process(InputImage.fromBitmap(bitmap, 0)));
                tiles.put(new JSObject().put("top", top).put("bottom", bottom)
                    .put("lines", positionLines(result, width / (double) bitmap.getWidth(), (bottom - top) / (double) bitmap.getHeight(), top)));
            } finally {
                if (bitmap != decoded) bitmap.recycle();
                decoded.recycle();
            }
            if (bottom == height) break;
        }
        return tiles;
    }

    private static JSArray positionLines(Text result, double xScale, double yScale, int top) {
        JSArray lines = new JSArray();
        for (Text.TextBlock block : result.getTextBlocks()) {
            for (Text.Line line : block.getLines()) {
                Rect box = line.getBoundingBox();
                if (box == null || box.isEmpty() || line.getText().trim().isEmpty()) continue;
                lines.put(new JSObject().put("text", line.getText())
                    .put("left", box.left * xScale).put("right", box.right * xScale)
                    .put("top", top + box.top * yScale).put("bottom", top + box.bottom * yScale));
            }
        }
        return lines;
    }

    private static Rect region(int width, int height, int orientation, int top, int bottom) {
        switch (orientation) {
            case ExifInterface.ORIENTATION_TRANSPOSE:
            case ExifInterface.ORIENTATION_ROTATE_90:
                return new Rect(top, 0, bottom, height);
            case ExifInterface.ORIENTATION_TRANSVERSE:
            case ExifInterface.ORIENTATION_ROTATE_270:
                return new Rect(width - bottom, 0, width - top, height);
            case ExifInterface.ORIENTATION_ROTATE_180:
            case ExifInterface.ORIENTATION_FLIP_VERTICAL:
                return new Rect(0, height - bottom, width, height - top);
            default:
                return new Rect(0, top, width, bottom);
        }
    }

    private static Matrix transform(int orientation) {
        Matrix matrix = new Matrix();
        switch (orientation) {
            case ExifInterface.ORIENTATION_FLIP_HORIZONTAL: matrix.setScale(-1, 1); break;
            case ExifInterface.ORIENTATION_ROTATE_180: matrix.setRotate(180); break;
            case ExifInterface.ORIENTATION_FLIP_VERTICAL: matrix.setScale(1, -1); break;
            case ExifInterface.ORIENTATION_TRANSPOSE: matrix.setValues(new float[] {0, 1, 0, 1, 0, 0, 0, 0, 1}); break;
            case ExifInterface.ORIENTATION_ROTATE_90: matrix.setRotate(90); break;
            case ExifInterface.ORIENTATION_TRANSVERSE: matrix.setValues(new float[] {0, -1, 0, -1, 0, 0, 0, 0, 1}); break;
            case ExifInterface.ORIENTATION_ROTATE_270: matrix.setRotate(270); break;
            default: break;
        }
        return matrix;
    }
}
