package com.jremote.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

private val DarkColorScheme = darkColorScheme(
    primary = RemoteBlueDark,
    secondary = RemoteGreen,
    tertiary = RemoteBlue,
    background = RemoteNavy,
    surface = Color(0xFF202D49),
    onBackground = Color(0xFFF3F5FA),
    onSurface = Color(0xFFF3F5FA)
)

private val LightColorScheme = lightColorScheme(
    primary = RemoteBlue,
    onPrimary = Color.White,
    secondary = RemoteGreen,
    tertiary = RemoteNavy,
    background = RemoteBackground,
    surface = RemoteSurface,
    onBackground = RemoteText,
    onSurface = RemoteText
)

@Composable
fun JRemoteTheme(
    darkTheme: Boolean = false,
    content: @Composable () -> Unit
) {
    MaterialTheme(
        colorScheme = if (darkTheme) DarkColorScheme else LightColorScheme,
        typography = Typography,
        content = content
    )
}