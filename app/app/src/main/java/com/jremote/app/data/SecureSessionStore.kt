package com.jremote.app.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.nio.ByteBuffer
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class StoredSession(
    val token: String,
    val apiOrigin: String,
    val user: JRemoteUser
)

internal class SecureSessionStore(context: Context) {
    private val preferences =
        context.getSharedPreferences(PREFERENCES_NAME, Context.MODE_PRIVATE)

    fun save(token: String, apiOrigin: String, user: JRemoteUser) {
        val encryptedToken = encrypt(token)
        val saved = preferences.edit()
            .putString(KEY_TOKEN, encryptedToken)
            .putString(KEY_API_ORIGIN, apiOrigin)
            .putString(KEY_USER_NAME, user.name)
            .putString(KEY_USER_EMAIL, user.email)
            .putString(KEY_USER_AVATAR, user.avatar)
            .commit()
        if (!saved) throw BackendException("No se pudo guardar la sesión de forma segura.")
    }

    fun load(): StoredSession? {
        val encryptedToken = preferences.getString(KEY_TOKEN, null) ?: return null
        val apiOrigin = preferences.getString(KEY_API_ORIGIN, null)
            ?: throw BackendException("La sesión guardada no tiene un backend asociado.")
        val name = preferences.getString(KEY_USER_NAME, null)
            ?: throw BackendException("La sesión guardada no contiene el perfil de usuario.")
        val email = preferences.getString(KEY_USER_EMAIL, null)
            ?: throw BackendException("La sesión guardada no contiene el correo de usuario.")
        val avatar = preferences.getString(KEY_USER_AVATAR, null)
            ?: throw BackendException("La sesión guardada no contiene el perfil de usuario.")

        return StoredSession(
            token = decrypt(encryptedToken),
            apiOrigin = apiOrigin,
            user = JRemoteUser(name, email, avatar)
        )
    }

    fun loadUser(): JRemoteUser? = load()?.user

    fun clear() {
        if (!preferences.edit().clear().commit()) {
            throw BackendException("No se pudo borrar la sesión guardada.")
        }
    }

    private fun encrypt(value: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val encrypted = cipher.doFinal(value.toByteArray(Charsets.UTF_8))
        val packed = ByteBuffer.allocate(cipher.iv.size + encrypted.size)
            .put(cipher.iv)
            .put(encrypted)
            .array()
        return Base64.encodeToString(packed, Base64.NO_WRAP)
    }

    private fun decrypt(value: String): String {
        try {
            val packed = Base64.decode(value, Base64.NO_WRAP)
            if (packed.size <= IV_LENGTH + GCM_TAG_LENGTH_BYTES) {
                throw BackendException("La sesión guardada está dañada.")
            }
            val buffer = ByteBuffer.wrap(packed)
            val iv = ByteArray(IV_LENGTH).also(buffer::get)
            val encrypted = ByteArray(buffer.remaining()).also(buffer::get)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(GCM_TAG_LENGTH_BITS, iv))
            return String(cipher.doFinal(encrypted), Charsets.UTF_8)
        } catch (error: BackendException) {
            throw error
        } catch (error: Exception) {
            throw BackendException("No se pudo descifrar la sesión guardada.", cause = error)
        }
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
        val existing = keyStore.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE).run {
            init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setRandomizedEncryptionRequired(true)
                    .build()
            )
            generateKey()
        }
    }

    private companion object {
        const val PREFERENCES_NAME = "jremote_secure_session"
        const val KEY_ALIAS = "jremote.session.access-token"
        const val KEY_TOKEN = "access_token"
        const val KEY_API_ORIGIN = "api_origin"
        const val KEY_USER_NAME = "user_name"
        const val KEY_USER_EMAIL = "user_email"
        const val KEY_USER_AVATAR = "user_avatar"
        const val ANDROID_KEY_STORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_LENGTH = 12
        const val GCM_TAG_LENGTH_BITS = 128
        const val GCM_TAG_LENGTH_BYTES = GCM_TAG_LENGTH_BITS / 8
    }
}
