package com.jremote.app.ui.theme

import android.app.Activity
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.graphics.Color
import androidx.core.view.WindowCompat

private val DarkColorScheme = darkColorScheme(
    primary = RemoteBlueDark,
    onPrimary = Color(0xFF14214A),
    primaryContainer = Color(0xFF2B3D70),
    onPrimaryContainer = Color(0xFFE0E6FF),
    secondary = RemoteGreenDark,
    secondaryContainer = Color(0xFF194638),
    onSecondaryContainer = Color(0xFFD1F5E5),
    tertiary = RemoteBlueDark,
    background = Color(0xFF101827),
    surface = Color(0xFF19243A),
    surfaceVariant = Color(0xFF27334A),
    onBackground = Color(0xFFF3F5FA),
    onSurface = Color(0xFFF3F5FA),
    onSurfaceVariant = Color(0xFFB5C0D4)
)

private val LightColorScheme = lightColorScheme(
    primary = RemoteBlueLight,
    onPrimary = Color.White,
    primaryContainer = Color(0xFFEDF1FF),
    onPrimaryContainer = Color(0xFF243B88),
    secondary = RemoteGreenLight,
    secondaryContainer = Color(0xFFE7F6F0),
    onSecondaryContainer = Color(0xFF145D47),
    tertiary = RemoteNavy,
    background = RemoteBackground,
    surface = RemoteSurface,
    onBackground = RemoteTextLight,
    onSurface = RemoteTextLight,
    onSurfaceVariant = RemoteMutedLight
)

@Composable
fun JRemoteTheme(
    themeMode: JRemoteThemeMode,
    content: @Composable () -> Unit
) {
    val darkTheme = when (themeMode) {
        JRemoteThemeMode.SYSTEM -> isSystemInDarkTheme()
        JRemoteThemeMode.LIGHT -> false
        JRemoteThemeMode.DARK -> true
    }
    val view = LocalView.current
    SideEffect {
        val window = (view.context as? Activity)?.window ?: return@SideEffect
        WindowCompat.getInsetsController(window, view).apply {
            isAppearanceLightStatusBars = !darkTheme
            isAppearanceLightNavigationBars = !darkTheme
        }
    }
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColorScheme else LightColorScheme,
        typography = Typography,
        content = content
    )
}