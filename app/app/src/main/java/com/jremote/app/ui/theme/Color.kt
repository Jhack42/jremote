package com.jremote.app.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val RemoteBlueLight = Color(0xFF4568F5)
val RemoteBlueDark = Color(0xFF91A4FF)
val RemoteNavy = Color(0xFF172543)
val RemoteBackground = Color(0xFFF5F7FC)
val RemoteSurface = Color.White
val RemoteTextLight = Color(0xFF1B2540)
val RemoteMutedLight = Color(0xFF68738A)
val RemoteGreenLight = Color(0xFF168A66)
val RemoteGreenDark = Color(0xFF76D7B5)

val RemoteBlue: Color
    @Composable get() = MaterialTheme.colorScheme.primary

val RemoteBlueContainer: Color
    @Composable get() = MaterialTheme.colorScheme.primaryContainer

val RemoteGreen: Color
    @Composable get() = MaterialTheme.colorScheme.secondary

val RemoteGreenContainer: Color
    @Composable get() = MaterialTheme.colorScheme.secondaryContainer

val RemoteText: Color
    @Composable get() = MaterialTheme.colorScheme.onSurface

val RemoteMuted: Color
    @Composable get() = MaterialTheme.colorScheme.onSurfaceVariant
