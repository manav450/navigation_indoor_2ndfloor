package com.yourteam.wayfinder

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.wifi.WifiManager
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

    @PluginMethod
    fun scan(call: PluginCall) {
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

        try {
            @Suppress("DEPRECATION")
            wifiManager.startScan()
        } catch (_: SecurityException) {
            // Safe to ignore if OS throttles or blocks startScan(); we still read cached scanResults
        }

        @Suppress("DEPRECATION")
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
        call.resolve(response)
    }
}