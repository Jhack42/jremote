package com.jremote.app.ui

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.jremote.app.data.BackendRepository
import com.jremote.app.data.JRemoteDevice
import com.jremote.app.data.JRemoteUser
import com.jremote.app.ui.theme.JRemoteThemeMode

class JRemoteAppState(context: Context) {
    private val repository = BackendRepository(context.applicationContext)

    var themeMode by mutableStateOf(readThemeMode())
        private set
    var backendUrl by mutableStateOf(repository.savedBackendUrl())
        private set
    var account by mutableStateOf<JRemoteUser?>(null)
        private set
    var devices by mutableStateOf<List<JRemoteDevice>>(emptyList())
        private set
    var isInitializing by mutableStateOf(true)
        private set
    var isBusy by mutableStateOf(false)
        private set
    var errorMessage by mutableStateOf<String?>(null)
        private set

    suspend fun initialize() {
        try {
            if (backendUrl.isBlank()) return
            account = repository.savedUser()
            val validatedAccount = repository.restoreSession()
            account = validatedAccount
            if (validatedAccount != null) devices = repository.listDevices()
        } catch (error: Exception) {
            errorMessage = error.message ?: "No se pudo restaurar la sesión de JRemote."
        } finally {
            isInitializing = false
        }
    }

    suspend fun signIn(domain: String, email: String, password: String) {
        isBusy = true
        errorMessage = null
        try {
            saveBackendUrl(domain)
            if (errorMessage != null) return
            account = repository.signIn(email, password)
            devices = repository.listDevices()
        } catch (error: Exception) {
            errorMessage = error.message ?: "No se pudo iniciar sesión."
        } finally {
            isBusy = false
        }
    }

    suspend fun refreshDevices() {
        if (account == null) return
        isBusy = true
        errorMessage = null
        try {
            devices = repository.listDevices()
        } catch (error: Exception) {
            errorMessage = error.message ?: "No se pudieron cargar los dispositivos."
        } finally {
            isBusy = false
        }
    }

    fun saveBackendUrl(value: String) {
        errorMessage = null
        try {
            val changed = repository.saveBackendUrl(value)
            backendUrl = repository.savedBackendUrl()
            if (changed) {
                account = null
                devices = emptyList()
            }
        } catch (error: Exception) {
            errorMessage = error.message ?: "No se pudo guardar la URL del backend."
        }
    }

    fun updateThemeMode(value: JRemoteThemeMode) {
        try {
            repository.saveThemeMode(value.name)
            themeMode = value
        } catch (error: Exception) {
            errorMessage = error.message ?: "No se pudo guardar el tema."
        }
    }

    suspend fun signOut() {
        isBusy = true
        errorMessage = null
        try {
            repository.signOut()
        } catch (error: Exception) {
            errorMessage = error.message ?: "No se pudo cerrar la sesión con el backend."
        } finally {
            account = null
            devices = emptyList()
            isBusy = false
        }
    }

    fun clearError() {
        errorMessage = null
    }

    private fun readThemeMode(): JRemoteThemeMode =
        JRemoteThemeMode.entries.firstOrNull { it.name == repository.savedThemeMode() }
            ?: JRemoteThemeMode.DARK
}
