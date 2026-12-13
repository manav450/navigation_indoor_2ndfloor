package com.yourteam.wayfinder

import android.Manifest
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.wifi.WifiManager
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback

@CapacitorPlugin(
    name = "WifiScanner",
    permissions = [
        Permission(
            alias = "location",
            strings = [
                android.Manifest.permission.ACCESS_FINE_LOCATION,
                android.Manifest.permission.ACCESS_WIFI_STATE,
                android.Manifest.permission.CHANGE_WIFI_STATE
            ]
        )
    ]
)
class WifiScannerPlugin : Plugin() {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var pendingScanCall: PluginCall? = null
    private var pendingScanContext: Context? = null
    private var pendingScanReceiver: BroadcastReceiver? = null
    private var pendingScanTimeout: Runnable? = null

    companion object {
        private const val SCAN_TIMEOUT_MS = 15_000L
    }

    @PluginMethod
    fun scan(call: PluginCall) {
        if (pendingScanCall != null) {
            call.reject("A Wi-Fi scan is already in progress.")
            return
        }

        if (getPermissionState("location") != PermissionState.GRANTED) {
            requestPermissionForAlias("location", call, "locationPermissionCallback")
            return
        }
        performScan(call)
    }

    @PermissionCallback
    private fun locationPermissionCallback(call: PluginCall) {
        if (getPermissionState("location") == PermissionState.GRANTED) {
            performScan(call)
        } else {
            call.reject("Location permission is required to scan Wi-Fi networks.")
        }
    }

    @Suppress("DEPRECATION")
    private fun performScan(call: PluginCall) {
        val ctx = context ?: run {
            call.reject("Android context unavailable.")
            return
        }

        val hasFineLocation = ContextCompat.checkSelfPermission(
            ctx,
            Manifest.permission.ACCESS_FINE_LOCATION
        ) == PackageManager.PERMISSION_GRANTED

        if (!hasFineLocation) {
            call.reject("ACCESS_FINE_LOCATION permission not granted.")
            return
        }

        val wifiManager = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        if (wifiManager == null) {
            call.reject("WifiManager unavailable on this device.")
            return
        }

        if (pendingScanCall != null) {
            call.reject("A Wi-Fi scan is already in progress.")
            return
        }

        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                if (intent?.action != WifiManager.SCAN_RESULTS_AVAILABLE_ACTION) {
                    return
                }

                if (!intent.getBooleanExtra(WifiManager.EXTRA_RESULTS_UPDATED, false)) {
                    rejectPendingScan(
                        call,
                        "Android did not provide fresh Wi-Fi scan results. Wait and try again.",
                    )
                    return
                }

                resolvePendingScan(call, wifiManager)
            }
        }

        try {
            ContextCompat.registerReceiver(
                ctx,
                receiver,
                IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION),
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
        } catch (_: SecurityException) {
            call.reject("Permission was denied while registering for Wi-Fi scan results.")
            return
        }

        pendingScanCall = call
        pendingScanContext = ctx
        pendingScanReceiver = receiver
        val timeout = Runnable {
            rejectPendingScan(
                call,
                "Timed out waiting for fresh Wi-Fi scan results. Check Wi-Fi and Location settings.",
            )
        }
        pendingScanTimeout = timeout
        mainHandler.postDelayed(timeout, SCAN_TIMEOUT_MS)

        val scanStarted = try {
            wifiManager.startScan()
        } catch (_: SecurityException) {
            rejectPendingScan(call, "Android denied permission to start a Wi-Fi scan.")
            return
        }

        if (!scanStarted) {
            rejectPendingScan(
                call,
                "Android could not start a fresh Wi-Fi scan. Wi-Fi may be off or scans may be throttled.",
            )
        }
    }

    @Suppress("DEPRECATION")
    private fun resolvePendingScan(call: PluginCall, wifiManager: WifiManager) {
        if (pendingScanCall !== call) {
            return
        }

        try {
            val rawResults = wifiManager.scanResults ?: emptyList()
            val resultsArray = JSArray()
            for (ap in rawResults) {
                val item = JSObject()
                item.put("bssid", ap.BSSID ?: "")
                item.put("rssi", ap.level)
                item.put("freq", ap.frequency)
                resultsArray.put(item)
            }

            val response = JSObject()
            response.put("results", resultsArray)
            clearPendingScan()
            call.resolve(response)
        } catch (_: SecurityException) {
            rejectPendingScan(call, "Android denied access to Wi-Fi scan results.")
        }
    }

    private fun rejectPendingScan(call: PluginCall, message: String) {
        if (pendingScanCall !== call) {
            return
        }

        clearPendingScan()
        call.reject(message)
    }

    private fun clearPendingScan() {
        pendingScanTimeout?.let { mainHandler.removeCallbacks(it) }
        pendingScanTimeout = null

        val receiver = pendingScanReceiver
        val receiverContext = pendingScanContext
        pendingScanReceiver = null
        pendingScanContext = null
        pendingScanCall = null
        if (receiver != null && receiverContext != null) {
            receiverContext.unregisterReceiver(receiver)
        }
    }

    override fun handleOnDestroy() {
        val call = pendingScanCall
        clearPendingScan()
        call?.reject("Wi-Fi scan cancelled because the app was closed.")
        super.handleOnDestroy()
    }
}