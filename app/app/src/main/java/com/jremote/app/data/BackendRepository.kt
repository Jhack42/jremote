package com.jremote.app.data

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.io.IOException
import java.net.URI
import java.net.URISyntaxException
import java.util.concurrent.TimeUnit

class BackendRepository(context: Context) {
    private val preferences =
        context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)
    private val sessionStore = SecureSessionStore(context.applicationContext)
    private val client = OkHttpClient.Builder()
        .connectTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .readTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(REQUEST_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        .build()

    fun savedBackendUrl(): String = preferences.getString(KEY_BACKEND_URL, "").orEmpty()

    fun savedThemeMode(): String = preferences.getString(KEY_THEME_MODE, DEFAULT_THEME_MODE).orEmpty()

    fun saveThemeMode(value: String) {
        if (value !in THEME_MODES) throw BackendException("El tema seleccionado no es válido.")
        if (!preferences.edit().putString(KEY_THEME_MODE, value).commit()) {
            throw BackendException("No se pudo guardar el tema seleccionado.")
        }
    }

    fun savedUser(): JRemoteUser? = sessionStore.loadUser()

    fun saveBackendUrl(value: String): Boolean {
        val normalized = normalizeBackendUrl(value)
        val previous = savedBackendUrl()
        if (previous == normalized) return false
        val previousOrigin = previous.takeIf(String::isNotBlank)?.let(::originOf)
        val newOrigin = originOf(normalized)
        if (previousOrigin != null && previousOrigin != newOrigin) sessionStore.clear()
        if (!preferences.edit().putString(KEY_BACKEND_URL, normalized).commit()) {
            throw BackendException("No se pudo guardar la dirección del backend.")
        }
        return true
    }

    suspend fun signIn(email: String, password: String): JRemoteUser = withContext(Dispatchers.IO) {
        requireBackendUrl()
        if (email.isBlank() || password.isEmpty()) {
            throw BackendException("Escribe tu correo y contraseña.")
        }
        val response = request(
            path = "/api/desktop/auth/login",
            method = "POST",
            body = JSONObject()
                .put("email", email.trim())
                .put("password", password)
        ).asObject()
        if (!response.optBoolean("success")) {
            throw BackendException(response.optString("message").ifBlank {
                "El backend no confirmó el inicio de sesión."
            })
        }
        val token = response.optString("accessToken")
        if (token.isBlank()) throw invalidResponse()
        val user = parseUser(response.optJSONObject("user") ?: throw invalidResponse())
        sessionStore.save(token, configuredOrigin(), user)
        user
    }

    suspend fun restoreSession(): JRemoteUser? = withContext(Dispatchers.IO) {
        val stored = sessionStore.load() ?: return@withContext null
        if (stored.apiOrigin != configuredOrigin()) {
            sessionStore.clear()
            return@withContext null
        }
        val response = request(
            path = "/api/desktop/auth/check",
            method = "GET",
            token = stored.token
        ).asObject()
        if (!response.optBoolean("authenticated")) {
            sessionStore.clear()
            return@withContext null
        }
        parseUser(response.optJSONObject("user") ?: throw invalidResponse())
    }

    suspend fun signOut() = withContext(Dispatchers.IO) {
        val stored = sessionStore.load()
        var requestError: Throwable? = null
        if (stored != null && savedBackendUrl().isNotBlank()) {
            try {
                val response = request(
                    path = "/api/desktop/auth/logout",
                    method = "POST",
                    token = stored.token
                ).asObject()
                if (!response.optBoolean("success")) {
                    throw BackendException(response.optString("message").ifBlank {
                        "El backend no confirmó el cierre de sesión."
                    })
                }
            } catch (error: Exception) {
                requestError = error
            }
        }
        sessionStore.clear()
        requestError?.let { throw it }
    }

    suspend fun listDevices(): List<JRemoteDevice> = withContext(Dispatchers.IO) {
        val token = requireSessionToken()
        val devicesResponse = request("/api/jremote/devices", "GET", token = token) as? JSONArray
            ?: throw invalidResponse()
        val favoritesResponse = request("/api/jremote/favorites", "GET", token = token) as? JSONArray
            ?: throw invalidResponse()
        val favorites = parseFavorites(favoritesResponse)
        buildList(devicesResponse.length()) {
            for (index in 0 until devicesResponse.length()) {
                add(parseDevice(devicesResponse.getJSONObject(index), favorites))
            }
        }
    }

    suspend fun startSession(deviceId: String): JRemoteSession = withContext(Dispatchers.IO) {
        val token = requireSessionToken()
        val created = request(
            path = "/api/jremote/sessions",
            method = "POST",
            body = JSONObject().put("deviceId", deviceId),
            token = token
        ).asObject().parseSession()

        try {
            if (!created.deviceId.equals(deviceId, ignoreCase = true)) {
                throw BackendException("El backend creó una sesión para otro dispositivo.")
            }
            val confirmed = request(
                path = "/api/jremote/sessions/${created.id}",
                method = "GET",
                token = token
            ).asObject().parseSession()
            if (!confirmed.deviceId.equals(deviceId, ignoreCase = true)) {
                throw BackendException("La sesión confirmada pertenece a otro dispositivo.")
            }
            if (confirmed.status == "failed" || confirmed.status == "disconnected") {
                throw BackendException("El backend confirmó la sesión como ${confirmed.status}.")
            }
            confirmed
        } catch (error: Exception) {
            try {
                endSessionRequest(created.id, token)
            } catch (cleanupError: Exception) {
                throw BackendException(
                    "No se pudo validar la sesión (${error.message}) ni cerrarla en el backend (${cleanupError.message}).",
                    cause = cleanupError
                )
            }
            throw error
        }
    }

    suspend fun endSession(sessionId: String) = withContext(Dispatchers.IO) {
        endSessionRequest(sessionId, requireSessionToken())
    }

    fun signalingUrl(sessionId: String): String {
        if (!UUID_PATTERN.matches(sessionId)) {
            throw BackendException("El identificador de sesión no es válido.")
        }
        val backend = URI(requireBackendUrl())
        val scheme = if (backend.scheme == "https") "wss" else "ws"
        val path = "${backend.path.trimEnd('/')}/api/jremote/signaling/$sessionId/viewer"
        return URI(scheme, backend.rawUserInfo, backend.host, backend.port, path, null, null).toASCIIString()
    }

    fun accessToken(): String = requireSessionToken()

    private fun requireSessionToken(): String =
        sessionStore.load()?.takeIf { it.apiOrigin == configuredOrigin() }?.token
            ?: throw BackendException("Inicia sesión para consultar tus dispositivos.")

    private fun request(
        path: String,
        method: String,
        body: JSONObject? = null,
        token: String? = null
    ): Any {
        val backendUrl = requireBackendUrl()
        val requestBody = body?.toString()?.toRequestBody(JSON_MEDIA_TYPE)
            ?: if (method in METHODS_WITH_EMPTY_BODY) ByteArray(0).toRequestBody(null) else null
        val builder = Request.Builder()
            .url("$backendUrl$path")
            .header("Accept", "application/json")
        if (requestBody != null) builder.header("Content-Type", "application/json")
        if (token != null) builder.header("Authorization", "Bearer $token")
        builder.method(method, requestBody)

        try {
            client.newCall(builder.build()).execute().use { response ->
                val responseText = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    val message = parseErrorMessage(responseText)
                    throw BackendException(
                        message ?: "El backend respondió con HTTP ${response.code}.",
                        httpStatus = response.code
                    )
                }
                if (response.code == HTTP_NO_CONTENT) return JSONObject()
                if (!response.header("Content-Type").orEmpty().contains("application/json", true)) {
                    throw BackendException("El backend devolvió una respuesta que no es JSON.")
                }
                return try {
                    org.json.JSONTokener(responseText).nextValue()
                } catch (error: JSONException) {
                    throw BackendException("El backend devolvió JSON no válido.", cause = error)
                }
            }
        } catch (error: BackendException) {
            throw error
        } catch (error: IOException) {
            throw BackendException(
                "No se pudo contactar con ${URI(backendUrl).host}. Revisa la URL y la conexión.",
                cause = error
            )
        } catch (error: IllegalArgumentException) {
            throw BackendException("La solicitud al backend no es válida.", cause = error)
        }
    }

    private fun requireBackendUrl(): String =
        savedBackendUrl().ifBlank {
            throw BackendException("Configura la URL del backend en Ajustes > Conexión.")
        }

    private fun configuredOrigin(): String = originOf(requireBackendUrl())

    private fun parseUser(value: JSONObject): JRemoteUser {
        val email = value.optString("correo")
        val username = value.optString("nombreUsuario")
        if (email.isBlank() || username.isBlank()) throw invalidResponse()
        val name = listOf(value.optString("nombre"), value.optString("apellido"))
            .filter(String::isNotBlank)
            .joinToString(" ")
            .ifBlank { username }
        return JRemoteUser(name, email, name.take(2).uppercase())
    }

    private fun parseFavorites(favorites: JSONArray): Set<String> {
        return buildSet {
            for (index in 0 until favorites.length()) {
                val device = favorites.optJSONObject(index)?.optJSONObject("device")
                    ?: throw invalidResponse()
                val id = device.optString("publicId")
                if (id.isBlank()) throw invalidResponse()
                add(id)
            }
        }
    }

    private fun parseDevice(value: JSONObject, favorites: Set<String>): JRemoteDevice {
        val id = value.optString("publicId")
        val name = value.optString("deviceName")
        val os = value.optString("operatingSystem")
        val status = when (value.optString("status")) {
            "ONLINE" -> DeviceStatus.ONLINE
            "OFFLINE" -> DeviceStatus.OFFLINE
            "BUSY" -> DeviceStatus.BUSY
            else -> throw invalidResponse()
        }
        val permission = value.optString("permission")
        if (
            id.isBlank() ||
            name.isBlank() ||
            os !in setOf("WINDOWS", "LINUX", "MACOS", "OTHER") ||
            permission !in setOf("OWNER", "VIEW", "CONTROL", "ADMIN")
        ) {
            throw invalidResponse()
        }
        return JRemoteDevice(
            id = id,
            name = name,
            hostname = value.optStringOrNull("hostname"),
            operatingSystem = os,
            osVersion = value.optStringOrNull("osVersion"),
            status = status,
            lastSeenAt = value.optStringOrNull("lastSeenAt"),
            permission = permission,
            favorite = id in favorites
        )
    }

    private fun JSONObject.parseSession(): JRemoteSession {
        val id = optString("id")
        val deviceId = optString("deviceId")
        val deviceName = optString("deviceName")
        val status = optString("status")
        val startedAt = optString("startedAt")
        val permission = optString("permission")
        if (
            !UUID_PATTERN.matches(id) ||
            !UUID_PATTERN.matches(deviceId) ||
            deviceName.isBlank() ||
            status !in setOf("connecting", "connected", "disconnected", "failed") ||
            startedAt.isBlank() ||
            permission !in setOf("OWNER", "VIEW", "CONTROL", "ADMIN")
        ) {
            throw invalidResponse()
        }
        return JRemoteSession(id, deviceId, deviceName, status, startedAt, permission)
    }

    private fun endSessionRequest(sessionId: String, token: String) {
        if (!UUID_PATTERN.matches(sessionId)) {
            throw BackendException("El identificador de sesión no es válido.")
        }
        request(
            path = "/api/jremote/sessions/$sessionId/end",
            method = "POST",
            token = token
        )
    }

    private fun parseErrorMessage(value: String): String? =
        try {
            JSONObject(value).optString("message").takeIf(String::isNotBlank)
        } catch (_: JSONException) {
            null
        }

    private fun normalizeBackendUrl(value: String): String {
        val uri = try {
            URI(value.trim())
        } catch (error: URISyntaxException) {
            throw BackendException("La URL del backend no es válida.", cause = error)
        }
        val scheme = uri.scheme?.lowercase()
        if (
            scheme == null ||
            scheme !in setOf("https", "http") ||
            uri.host.isNullOrBlank() ||
            uri.rawUserInfo != null ||
            uri.rawQuery != null ||
            uri.rawFragment != null ||
            uri.path !in listOf("", "/")
        ) {
            throw BackendException("Usa una URL base HTTP(S), sin rutas, parámetros ni credenciales.")
        }
        return "$scheme://${uri.rawAuthority.lowercase()}".trimEnd('/')
    }

    private fun originOf(value: String): String {
        val uri = URI(value)
        return "${uri.scheme}://${uri.rawAuthority}".trimEnd('/')
    }

    private fun invalidResponse() =
        BackendException("El backend devolvió datos con formato no válido.")

    private fun Any.asObject(): JSONObject =
        this as? JSONObject ?: throw invalidResponse()

    private fun JSONObject.optStringOrNull(key: String): String? =
        if (isNull(key) || !has(key)) null else optString(key).takeIf(String::isNotBlank)

    private companion object {
        const val PREFERENCES_NAME = "jremote_app_settings"
        const val KEY_BACKEND_URL = "backend_url"
        const val KEY_THEME_MODE = "theme_mode"
        const val DEFAULT_THEME_MODE = "DARK"
        const val REQUEST_TIMEOUT_SECONDS = 15L
        const val HTTP_NO_CONTENT = 204
        val THEME_MODES = setOf("SYSTEM", "LIGHT", "DARK")
        val METHODS_WITH_EMPTY_BODY = setOf("POST", "PUT", "PATCH")
        val UUID_PATTERN = Regex("^[0-9a-fA-F]{8}-(?:[0-9a-fA-F]{4}-){3}[0-9a-fA-F]{12}$")
        val JSON_MEDIA_TYPE = "application/json; charset=utf-8".toMediaType()
    }
}
