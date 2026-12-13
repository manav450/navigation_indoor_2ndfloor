package com.yourteam.wayfinder

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.net.wifi.WifiManager
import android.os.Build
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

        val results = try {
            @Suppress("DEPRECATION")
            wifiManager.startScan()

            @Suppress("DEPRECATION")
            wifiManager.scanResults ?: emptyList()
        } catch (e: SecurityException) {
            call.reject("Wi-Fi scan blocked by system permission: ${e.message}")
            return
        }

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
        call.resolve(ret)
    }
}