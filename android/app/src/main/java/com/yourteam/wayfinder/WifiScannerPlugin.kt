package com.yourteam.wayfinder

import android.Manifest
import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.wifi.WifiManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import java.util.concurrent.atomic.AtomicBoolean

@CapacitorPlugin(
    name = "WifiScanner",
    permissions = [
        Permission(
            alias = "location",
            strings = [
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION
            ]
        ),
        Permission(
            alias = "nearbyWifi",
            strings = [Manifest.permission.NEARBY_WIFI_DEVICES]
        )
    ]
)
class WifiScannerPlugin : Plugin() {

    private companion object {
        const val SCAN_TIMEOUT_MS = 8_000L
    }

    @PluginMethod
    fun scan(call: PluginCall) {
        val hasLocation = getPermissionState("location") == PermissionState.GRANTED
        val hasNearbyWifi = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getPermissionState("nearbyWifi") == PermissionState.GRANTED
        } else {
            true
        }

        if (!hasLocation || !hasNearbyWifi) {
            requestAllPermissions(call, "permissionsCallback")
            return
        }

        performWifiScan(call)
    }

    @PermissionCallback
    private fun permissionsCallback(call: PluginCall) {
        val hasLocation = getPermissionState("location") == PermissionState.GRANTED
        val hasNearbyWifi = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getPermissionState("nearbyWifi") == PermissionState.GRANTED
        } else {
            true
        }

        if (!hasLocation || !hasNearbyWifi) {
            call.reject("Location or Nearby Wi-Fi permission is required to scan Wi-Fi.")
            return
        }

        performWifiScan(call)
    }

    @SuppressLint("MissingPermission")
    private fun performWifiScan(call: PluginCall) {
        val wifiManager = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        if (wifiManager == null) {
            call.reject("WifiManager unavailable")
            return
        }

        val appContext = context.applicationContext
        val handler = Handler(Looper.getMainLooper())
        val scanStartedAtMicros = SystemClock.elapsedRealtimeNanos() / 1_000
        val completed = AtomicBoolean(false)
        var receiverRegistered = false
        var scanRequested = false
        var receiver: BroadcastReceiver? = null
        var timeout: Runnable? = null

        fun finishScan(resultsUpdated: Boolean, error: String?) {
            if (!completed.compareAndSet(false, true)) {
                return
            }
            timeout?.let { handler.removeCallbacks(it) }
            val activeReceiver = receiver
            if (receiverRegistered && activeReceiver != null) {
                try {
                    appContext.unregisterReceiver(activeReceiver)
                } catch (_: IllegalArgumentException) {
                    // The receiver may already have been removed by Android.
                }
                receiverRegistered = false
            }
            call.setKeepAlive(false)

            if (error != null) {
                call.reject(error)
                return
            }

            val results = try {
                @Suppress("DEPRECATION")
                wifiManager.scanResults ?: emptyList()
            } catch (e: SecurityException) {
                call.reject("Wi-Fi scan blocked by system permission: ${e.message}")
                return
            }
            val resultsAreCurrent = results.isEmpty() ||
                results.any { it.timestamp >= scanStartedAtMicros }
            val fresh = scanRequested && resultsUpdated && resultsAreCurrent
            val list = JSArray()
            for (ap in results) {
                val item = JSObject()
                @Suppress("DEPRECATION")
                item.put("ssid", ap.SSID ?: "")
                @Suppress("DEPRECATION")
                item.put("bssid", ap.BSSID ?: "")
                item.put("rssi", ap.level)
                item.put("frequency", ap.frequency)
                list.put(item)
            }

            val ret = JSObject()
            ret.put("scanResults", list)
            ret.put("fresh", fresh)
            ret.put("scanRequested", scanRequested)
            call.resolve(ret)
        }

        val scanReceiver = object : BroadcastReceiver() {
            override fun onReceive(broadcastContext: Context?, intent: Intent?) {
                val resultsUpdated = intent?.getBooleanExtra(
                    WifiManager.EXTRA_RESULTS_UPDATED,
                    false,
                ) ?: false
                finishScan(resultsUpdated, null)
            }
        }
        receiver = scanReceiver
        val scanTimeout = Runnable { finishScan(false, null) }
        timeout = scanTimeout

        try {
            val filter = IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                appContext.registerReceiver(scanReceiver, filter, Context.RECEIVER_EXPORTED)
            } else {
                @Suppress("DEPRECATION")
                appContext.registerReceiver(scanReceiver, filter)
            }
            receiverRegistered = true
            call.setKeepAlive(true)

            @Suppress("DEPRECATION")
            scanRequested = wifiManager.startScan()
            if (scanRequested) {
                handler.postDelayed(scanTimeout, SCAN_TIMEOUT_MS)
            } else {
                finishScan(false, null)
            }
        } catch (e: SecurityException) {
            finishScan(false, "Wi-Fi scan blocked by system permission: ${e.message}")
        }
    }
}