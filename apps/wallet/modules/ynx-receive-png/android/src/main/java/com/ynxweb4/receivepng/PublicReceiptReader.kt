package com.ynxweb4.receivepng

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.graphics.BitmapFactory
import android.net.Uri
import com.google.android.gms.tasks.Tasks
import com.google.mlkit.vision.barcode.BarcodeScannerOptions
import com.google.mlkit.vision.barcode.BarcodeScanning
import com.google.mlkit.vision.barcode.common.Barcode
import com.google.mlkit.vision.common.InputImage
import expo.modules.kotlin.activityresult.AppContextActivityResultContract
import java.util.concurrent.TimeUnit

/** Picker-only input. Never persist a grant, open an external URL, or expose
 * an arbitrary QR payload, file name or URI to JS. */
internal data class PublicReceiptSelection(val cancelled: Boolean, val uri: Uri?)
internal class OpenReceivingPNG : AppContextActivityResultContract<String, PublicReceiptSelection> {
  override fun createIntent(context: Context, input: String) = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
    addCategory(Intent.CATEGORY_OPENABLE)
    type = "image/png"
    putExtra(Intent.EXTRA_LOCAL_ONLY, true)
    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, false)
  }
  override fun parseResult(input: String, resultCode: Int, intent: Intent?) = PublicReceiptSelection(
    resultCode == Activity.RESULT_CANCELED,
    if (resultCode == Activity.RESULT_OK && intent?.clipData == null) intent?.data else null
  )
}

internal fun readReceivingURI(context: Context, uri: Uri): String {
  require(uri.scheme == "content" && !uri.authority.isNullOrBlank())
  val bytes = ByteArray(524289)
  var size = 0
  context.contentResolver.openInputStream(uri)!!.use { stream ->
    while (size < bytes.size) {
      val count = stream.read(bytes, size, bytes.size - size)
      if (count == -1) break
      require(count > 0)
      size += count
    }
  }
  require(size in 24..524288)
  val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
  BitmapFactory.decodeByteArray(bytes, 0, size, bounds)
  require(bounds.outMimeType == "image/png" && bounds.outWidth in 64..2048 && bounds.outHeight in 64..2048)
  val bitmap = requireNotNull(BitmapFactory.decodeByteArray(bytes, 0, size))
  val options = BarcodeScannerOptions.Builder().setBarcodeFormats(Barcode.FORMAT_QR_CODE).build()
  val reader = BarcodeScanning.getClient(options)
  try {
    val code = Tasks.await(reader.process(InputImage.fromBitmap(bitmap, 0)), 12, TimeUnit.SECONDS).single()
    val raw = requireNotNull(code.rawValue)
    require(code.format == Barcode.FORMAT_QR_CODE && raw.length <= 256)
    require(Regex("ynx:ynx1[023456789acdefghjklmnpqrstuvwxyz]{38}\\?chainId=ynx_6423-1&asset=YNXT").matches(raw))
    require(raw.toByteArray(Charsets.US_ASCII).contentEquals(code.rawBytes))
    return raw
  } finally {
    reader.close()
    // The model can still own the bitmap after a timeout. Let GC reclaim it.
  }
}
