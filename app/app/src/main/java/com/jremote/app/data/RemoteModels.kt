package com.jremote.app.data

data class JRemoteUser(
    val name: String,
    val email: String,
    val avatar: String
)

enum class DeviceStatus {
    ONLINE,
    OFFLINE,
    BUSY
}

data class JRemoteDevice(
    val id: String,
    val name: String,
    val hostname: String?,
    val operatingSystem: String,
    val osVersion: String?,
    val status: DeviceStatus,
    val lastSeenAt: String?,
    val permission: String,
    val favorite: Boolean
)

data class JRemoteSession(
    val id: String,
    val deviceId: String,
    val deviceName: String,
    val status: String,
    val startedAt: String,
    val permission: String
)

class BackendException(
    message: String,
    val httpStatus: Int? = null,
    cause: Throwable? = null
) : Exception(message, cause)
