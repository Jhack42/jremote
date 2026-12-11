package com.jremote.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ArrowForward
import androidx.compose.material.icons.outlined.Computer
import androidx.compose.material.icons.outlined.Devices
import androidx.compose.material.icons.outlined.Home
import androidx.compose.material.icons.outlined.Logout
import androidx.compose.material.icons.outlined.Person
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Shield
import androidx.compose.material.icons.outlined.Smartphone
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.FilterChip
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarDuration
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import com.jremote.app.data.DeviceStatus
import com.jremote.app.data.JRemoteDevice
import com.jremote.app.data.JRemoteUser
import com.jremote.app.ui.theme.RemoteBlue
import com.jremote.app.ui.theme.RemoteBlueContainer
import com.jremote.app.ui.theme.RemoteGreen
import com.jremote.app.ui.theme.RemoteGreenContainer
import com.jremote.app.ui.theme.RemoteMuted
import com.jremote.app.ui.theme.RemoteNavy
import com.jremote.app.ui.theme.RemoteText
import com.jremote.app.ui.theme.JRemoteTheme
import com.jremote.app.ui.theme.JRemoteThemeMode
import java.net.URI
import java.net.URISyntaxException

private data class AppDestination(
    val label: String,
    val icon: ImageVector
)

private val destinations = listOf(
    AppDestination("Inicio", Icons.Outlined.Home),
    AppDestination("Dispositivos", Icons.Outlined.Devices),
    AppDestination("Ajustes", Icons.Outlined.Settings)
)

@Composable
fun JRemoteApp() {
    var selectedDestination by rememberSaveable { mutableIntStateOf(0) }
    val context = LocalContext.current
    val state = remember(context) { JRemoteAppState(context) }
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    LaunchedEffect(state) { state.initialize() }
    LaunchedEffect(state.backendUrl) {
        if (usesInsecureRemoteHttp(state.backendUrl)) {
            snackbarHostState.showSnackbar(
                message = "HTTP remoto no cifra las comunicaciones. Úsalo solo en una red confiable; se recomienda HTTPS.",
                withDismissAction = true,
                duration = SnackbarDuration.Short
            )
        }
    }

    JRemoteTheme(themeMode = state.themeMode) {
        Scaffold(
            contentWindowInsets = WindowInsets.safeDrawing,
            containerColor = MaterialTheme.colorScheme.background,
            snackbarHost = { SnackbarHost(snackbarHostState) },
            bottomBar = {
                NavigationBar(
                    containerColor = MaterialTheme.colorScheme.surface,
                    tonalElevation = 8.dp
                ) {
                    destinations.forEachIndexed { index, destination ->
                        NavigationBarItem(
                            selected = selectedDestination == index,
                            onClick = { selectedDestination = index },
                            icon = {
                                Icon(
                                    imageVector = destination.icon,
                                    contentDescription = null,
                                    modifier = Modifier.size(22.dp)
                                )
                            },
                            label = { Text(destination.label) },
                            colors = NavigationBarItemDefaults.colors(
                                selectedIconColor = RemoteBlue,
                                selectedTextColor = RemoteBlue,
                                indicatorColor = RemoteBlueContainer
                            )
                        )
                    }
                }
            }
        ) { innerPadding ->
            when (selectedDestination) {
                0 -> HomeScreen(
                    modifier = Modifier.padding(innerPadding),
                    onOpenDevices = { selectedDestination = 1 },
                    onOpenSettings = { selectedDestination = 2 }
                )
                1 -> DevicesScreen(
                    modifier = Modifier.padding(innerPadding),
                    account = state.account,
                    devices = state.devices,
                    loading = state.isInitializing || state.isBusy,
                    backendUrl = state.backendUrl,
                    errorMessage = state.errorMessage,
                    onSignIn = { domain, email, password ->
                        scope.launch { state.signIn(domain, email, password) }
                    },
                    onRefresh = { scope.launch { state.refreshDevices() } },
                    onClearError = state::clearError
                )
                else -> SettingsScreen(
                    modifier = Modifier.padding(innerPadding),
                    backendUrl = state.backendUrl,
                    account = state.account,
                    themeMode = state.themeMode,
                    busy = state.isBusy,
                    errorMessage = state.errorMessage,
                    onSaveBackendUrl = state::saveBackendUrl,
                    onThemeChange = state::updateThemeMode,
                    onSignOut = { scope.launch { state.signOut() } },
                    onClearError = state::clearError
                )
            }
        }
    }
}

@Composable
private fun HomeScreen(
    modifier: Modifier = Modifier,
    onOpenDevices: () -> Unit,
    onOpenSettings: () -> Unit
) {
    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(
            start = 22.dp,
            top = 18.dp,
            end = 22.dp,
            bottom = 28.dp
        ),
        verticalArrangement = Arrangement.spacedBy(18.dp)
    ) {
        item { HomeHeader(onOpenSettings) }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    text = "Tu espacio remoto",
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    color = RemoteText
                )
                Text(
                    text = "Conecta con tus equipos desde cualquier lugar.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = RemoteMuted
                )
            }
        }
        item { ConnectHeroCard(onOpenDevices) }
        item { SectionTitle(title = "Este dispositivo", action = "Android") }
        item { LocalDeviceCard() }
        item { SectionTitle(title = "Acceso como anfitrión", action = "Tu teléfono") }
        item { HostModeCard() }
        item { BuildNote() }
    }
}

@Composable
private fun HomeHeader(onOpenSettings: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 2.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Box(
                modifier = Modifier
                    .size(42.dp)
                    .clip(RoundedCornerShape(14.dp))
                    .background(RemoteBlue),
                contentAlignment = Alignment.Center
            ) {
                Icon(
                    imageVector = Icons.Outlined.Computer,
                    contentDescription = null,
                    tint = Color.White,
                    modifier = Modifier.size(23.dp)
                )
            }
            Spacer(Modifier.width(10.dp))
            Column(verticalArrangement = Arrangement.spacedBy(0.dp)) {
                Text(
                    text = "JREMOTE",
                    fontSize = 17.sp,
                    fontWeight = FontWeight.ExtraBold,
                    letterSpacing = 1.1.sp,
                    color = RemoteText
                )
                Text(
                    text = "ACCESO REMOTO",
                    fontSize = 9.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 1.2.sp,
                    color = RemoteMuted
                )
            }
        }

        Surface(
            modifier = Modifier
                .size(42.dp),
            shape = CircleShape,
            color = RemoteBlueContainer,
            onClick = onOpenSettings
        ) {
            Box(contentAlignment = Alignment.Center) {
                Icon(
                    imageVector = Icons.Outlined.Person,
                    contentDescription = "Perfil",
                    tint = RemoteBlue,
                    modifier = Modifier.size(22.dp)
                )
            }
        }
    }
}

@Composable
private fun ConnectHeroCard(onOpenDevices: () -> Unit) {
    Card(
        onClick = onOpenDevices,
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(26.dp),
        colors = CardDefaults.cardColors(containerColor = RemoteNavy)
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .background(
                    Brush.linearGradient(
                        colors = listOf(RemoteNavy, Color(0xFF263D70), Color(0xFF344D92))
                    )
                )
                .padding(22.dp)
        ) {
            Column(
                modifier = Modifier.fillMaxWidth(0.78f),
                verticalArrangement = Arrangement.spacedBy(13.dp)
            ) {
                Surface(
                    shape = RoundedCornerShape(50),
                    color = Color.White.copy(alpha = 0.13f)
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Outlined.Shield,
                            contentDescription = null,
                            tint = Color(0xFFB7C7FF),
                            modifier = Modifier.size(14.dp)
                        )
                        Text(
                            text = "CONTROL SEGURO",
                            color = Color(0xFFE2E9FF),
                            fontSize = 10.sp,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 0.8.sp
                        )
                    }
                }
                Text(
                    text = "Tu escritorio,\nen tu bolsillo.",
                    color = Color.White,
                    fontSize = 25.sp,
                    lineHeight = 30.sp,
                    fontWeight = FontWeight.Bold
                )
                Text(
                    text = "Accede a tus dispositivos JRemote.",
                    color = Color(0xFFCED8F2),
                    style = MaterialTheme.typography.bodySmall
                )
                Surface(
                    shape = RoundedCornerShape(13.dp),
                    color = Color.White,
                    contentColor = RemoteNavy
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 13.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(7.dp)
                    ) {
                        Text(
                            text = "Ver dispositivos",
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Bold
                        )
                        Icon(
                            imageVector = Icons.Outlined.ArrowForward,
                            contentDescription = null,
                            modifier = Modifier.size(15.dp)
                        )
                    }
                }
            }
            Icon(
                imageVector = Icons.Outlined.Computer,
                contentDescription = null,
                tint = Color.White.copy(alpha = 0.10f),
                modifier = Modifier
                    .align(Alignment.BottomEnd)
                    .size(96.dp)
            )
        }
    }
}

@Composable
private fun SectionTitle(title: String, action: String) {
    Row(
        modifier = Modifier.fillMaxWidth(),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(
            text = title,
            modifier = Modifier.weight(1f),
            style = MaterialTheme.typography.titleMedium,
            fontWeight = FontWeight.Bold,
            color = RemoteText
        )
        Text(
            text = action,
            color = RemoteMuted,
            style = MaterialTheme.typography.labelMedium
        )
    }
}

@Composable
private fun LocalDeviceCard() {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(21.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface),
        elevation = CardDefaults.cardElevation(defaultElevation = 1.dp)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(17.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Surface(
                modifier = Modifier.size(48.dp),
                shape = RoundedCornerShape(16.dp),
                color = RemoteBlueContainer
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Outlined.Smartphone,
                        contentDescription = null,
                        tint = RemoteBlue,
                        modifier = Modifier.size(24.dp)
                    )
                }
            }
            Spacer(Modifier.width(13.dp))
            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                Text(
                    text = "Este teléfono",
                    color = RemoteText,
                    fontWeight = FontWeight.SemiBold,
                    style = MaterialTheme.typography.titleSmall
                )
                Text(
                    text = "JRemote para Android",
                    color = RemoteMuted,
                    style = MaterialTheme.typography.bodySmall
                )
            }
            StatusPill(label = "Local", background = RemoteGreenContainer, foreground = RemoteGreen)
        }
    }
}

@Composable
private fun HostModeCard() {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(21.dp),
        colors = CardDefaults.cardColors(containerColor = RemoteBlueContainer)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(17.dp),
            verticalAlignment = Alignment.Top
        ) {
            Surface(
                modifier = Modifier.size(42.dp),
                shape = RoundedCornerShape(14.dp),
                color = Color.White
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Outlined.Shield,
                        contentDescription = null,
                        tint = RemoteBlue,
                        modifier = Modifier.size(21.dp)
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    text = "Comparte este Android",
                    color = RemoteText,
                    fontWeight = FontWeight.Bold,
                    style = MaterialTheme.typography.titleSmall
                )
                Text(
                    text = "El acceso se activará solo cuando lo autorices en el teléfono.",
                    color = RemoteMuted,
                    style = MaterialTheme.typography.bodySmall,
                    lineHeight = 18.sp
                )
                Spacer(Modifier.height(2.dp))
                StatusPill(
                    label = "Configuración pendiente",
                    background = Color.White,
                    foreground = RemoteBlue
                )
            }
        }
    }
}

@Composable
private fun BuildNote() {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(MaterialTheme.colorScheme.surface)
            .padding(13.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = Icons.Outlined.Shield,
            contentDescription = null,
            tint = RemoteGreen,
            modifier = Modifier.size(17.dp)
        )
        Spacer(Modifier.width(9.dp))
        Text(
            text = "Las conexiones remotas requerirán tu aprobación.",
            color = RemoteMuted,
            style = MaterialTheme.typography.labelMedium
        )
    }
}

@Composable
private fun DevicesScreen(
    modifier: Modifier = Modifier,
    account: JRemoteUser?,
    devices: List<JRemoteDevice>,
    loading: Boolean,
    backendUrl: String,
    errorMessage: String?,
    onSignIn: (String, String, String) -> Unit,
    onRefresh: () -> Unit,
    onClearError: () -> Unit
) {
    var domain by rememberSaveable(backendUrl) { mutableStateOf(backendUrl) }
    var email by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }

    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(
            horizontal = 22.dp,
            vertical = 20.dp
        ),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        item {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "Dispositivos",
                        style = MaterialTheme.typography.headlineMedium,
                        fontWeight = FontWeight.Bold,
                        color = RemoteText
                    )
                    Text(
                        text = "Administra tus equipos JRemote.",
                        style = MaterialTheme.typography.bodyMedium,
                        color = RemoteMuted
                    )
                }
                if (account != null) {
                    TextButton(onClick = onRefresh, enabled = !loading) {
                        Icon(Icons.Outlined.Refresh, contentDescription = "Actualizar")
                    }
                }
            }
        }
        if (errorMessage != null) {
            item {
                ErrorCard(
                    message = errorMessage,
                    onDismiss = onClearError
                )
            }
        }
        if (account == null) {
            item {
                SignInCard(
                    domain = domain,
                    email = email,
                    password = password,
                    loading = loading,
                    onDomainChange = { domain = it },
                    onEmailChange = { email = it },
                    onPasswordChange = { password = it },
                    onSignIn = { onSignIn(domain.trim(), email.trim(), password) }
                )
            }
        } else {
            item {
                AccountCard(account, loading)
            }
            if (loading) {
                item {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(26.dp),
                        contentAlignment = Alignment.Center
                    ) {
                        CircularProgressIndicator(color = RemoteBlue)
                    }
                }
            } else if (devices.isEmpty()) {
                item {
                    EmptyDevicesCard()
                }
            } else {
                items(devices) { device ->
                    DeviceRow(device)
                }
            }
        }
    }
}

@Composable
private fun SignInCard(
    domain: String,
    email: String,
    password: String,
    loading: Boolean,
    onDomainChange: (String) -> Unit,
    onEmailChange: (String) -> Unit,
    onPasswordChange: (String) -> Unit,
    onSignIn: () -> Unit
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
    ) {
        Column(
            modifier = Modifier.padding(20.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Surface(
                    modifier = Modifier.size(42.dp),
                    shape = RoundedCornerShape(14.dp),
                    color = RemoteBlue
                ) {
                    Box(contentAlignment = Alignment.Center) {
                        Icon(
                            imageVector = Icons.Outlined.Computer,
                            contentDescription = null,
                            tint = Color.White,
                            modifier = Modifier.size(22.dp)
                        )
                    }
                }
                Spacer(Modifier.width(12.dp))
                Column {
                    Text(
                        text = "JREMOTE",
                        color = RemoteText,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.ExtraBold,
                        letterSpacing = 1.1.sp
                    )
                    Text(
                        text = "ACCESO A TU CUENTA",
                        color = RemoteMuted,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 1.1.sp
                    )
                }
            }
            Text(
                text = "Inicia sesión",
                color = RemoteText,
                style = MaterialTheme.typography.titleLarge,
                fontWeight = FontWeight.Bold
            )
            Text(
                text = "Usa tu cuenta JRemote para consultar los equipos vinculados.",
                color = RemoteMuted,
                style = MaterialTheme.typography.bodyMedium
            )
            OutlinedTextField(
                value = domain,
                onValueChange = onDomainChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Dominio del servidor") },
                placeholder = { Text("https://servidor.com") },
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                    keyboardType = KeyboardType.Uri
                ),
                singleLine = true,
                enabled = !loading
            )
            Text(
                text = "Este dominio se guardará y se usará para todas las conexiones.",
                color = RemoteMuted,
                style = MaterialTheme.typography.labelSmall
            )
            OutlinedTextField(
                value = email,
                onValueChange = onEmailChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Correo electrónico") },
                keyboardOptions = androidx.compose.foundation.text.KeyboardOptions(
                    keyboardType = KeyboardType.Email
                ),
                singleLine = true,
                enabled = !loading
            )
            OutlinedTextField(
                value = password,
                onValueChange = onPasswordChange,
                modifier = Modifier.fillMaxWidth(),
                label = { Text("Contraseña") },
                visualTransformation = PasswordVisualTransformation(),
                singleLine = true,
                enabled = !loading
            )
            Button(
                onClick = onSignIn,
                modifier = Modifier.fillMaxWidth(),
                enabled = !loading && domain.isNotBlank() && email.isNotBlank() && password.isNotEmpty()
            ) {
                if (loading) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(18.dp),
                        color = Color.White,
                        strokeWidth = 2.dp
                    )
                    Spacer(Modifier.width(9.dp))
                }
                Text(if (loading) "Conectando…" else "Iniciar sesión")
            }
        }
    }
}

@Composable
private fun AccountCard(account: JRemoteUser, loading: Boolean) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(18.dp))
            .background(RemoteGreenContainer)
            .padding(16.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Surface(
            modifier = Modifier.size(42.dp),
            shape = CircleShape,
            color = Color.White
        ) {
            Box(contentAlignment = Alignment.Center) {
                Text(account.avatar, color = RemoteGreen, fontWeight = FontWeight.Bold)
            }
        }
        Spacer(Modifier.width(12.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(account.name, color = RemoteText, fontWeight = FontWeight.SemiBold)
            Text(account.email, color = RemoteMuted, style = MaterialTheme.typography.bodySmall)
        }
        if (loading) {
            CircularProgressIndicator(
                modifier = Modifier.size(20.dp),
                color = RemoteGreen,
                strokeWidth = 2.dp
            )
        }
    }
}

@Composable
private fun EmptyDevicesCard() {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 24.dp, vertical = 32.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(
                imageVector = Icons.Outlined.Devices,
                contentDescription = null,
                tint = RemoteBlue,
                modifier = Modifier.size(34.dp)
            )
            Text(
                text = "No hay dispositivos vinculados",
                color = RemoteText,
                fontWeight = FontWeight.Bold,
                style = MaterialTheme.typography.titleMedium
            )
            Text(
                text = "Vincula un equipo desde JRemote Desktop para que aparezca aquí.",
                color = RemoteMuted,
                style = MaterialTheme.typography.bodyMedium,
                lineHeight = 21.sp
            )
        }
    }
}

@Composable
private fun DeviceRow(device: JRemoteDevice) {
    val (statusText, statusBackground, statusColor) = when (device.status) {
        DeviceStatus.ONLINE -> Triple("En línea", RemoteGreenContainer, RemoteGreen)
        DeviceStatus.OFFLINE -> Triple(
            "Desconectado",
            MaterialTheme.colorScheme.surfaceVariant,
            RemoteMuted
        )
        DeviceStatus.BUSY -> Triple("En sesión", RemoteBlueContainer, RemoteBlue)
    }
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Surface(
                modifier = Modifier.size(44.dp),
                shape = RoundedCornerShape(14.dp),
                color = RemoteBlueContainer
            ) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(
                        imageVector = Icons.Outlined.Computer,
                        contentDescription = null,
                        tint = RemoteBlue,
                        modifier = Modifier.size(22.dp)
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                Text(
                    text = device.name,
                    color = RemoteText,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Text(
                    text = listOfNotNull(device.operatingSystem, device.osVersion).joinToString(" · "),
                    color = RemoteMuted,
                    style = MaterialTheme.typography.bodySmall
                )
            }
            StatusPill(statusText, statusBackground, statusColor)
        }
    }
}

@Composable
private fun SettingsScreen(
    modifier: Modifier = Modifier,
    backendUrl: String,
    account: JRemoteUser?,
    themeMode: JRemoteThemeMode,
    busy: Boolean,
    errorMessage: String?,
    onSaveBackendUrl: (String) -> Unit,
    onThemeChange: (JRemoteThemeMode) -> Unit,
    onSignOut: () -> Unit,
    onClearError: () -> Unit
) {
    var backendDraft by rememberSaveable(backendUrl) { mutableStateOf(backendUrl) }
    LazyColumn(
        modifier = modifier
            .fillMaxSize()
            .background(MaterialTheme.colorScheme.background),
        contentPadding = androidx.compose.foundation.layout.PaddingValues(
            horizontal = 22.dp,
            vertical = 20.dp
        ),
        verticalArrangement = Arrangement.spacedBy(16.dp)
    ) {
        item {
            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(
                    text = "Ajustes",
                    style = MaterialTheme.typography.headlineMedium,
                    fontWeight = FontWeight.Bold,
                    color = RemoteText
                )
                Text(
                    text = "Configura el backend y tu cuenta.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = RemoteMuted
                )
            }
        }
        if (errorMessage != null) {
            item { ErrorCard(errorMessage, onClearError) }
        }
        item {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(22.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Text(
                        text = "Conexión",
                        color = RemoteText,
                        fontWeight = FontWeight.Bold,
                        style = MaterialTheme.typography.titleMedium
                    )
                    Text(
                        text = "Introduce el origen del backend Quarkus, sin rutas ni parámetros.",
                        color = RemoteMuted,
                        style = MaterialTheme.typography.bodySmall
                    )
                    OutlinedTextField(
                        value = backendDraft,
                        onValueChange = { backendDraft = it },
                        modifier = Modifier.fillMaxWidth(),
                        label = { Text("Dominio del servidor") },
                        placeholder = { Text("http://192.168.1.20:8080") },
                        singleLine = true,
                        enabled = !busy
                    )
                    Text(
                        text = "Se admiten URL HTTP y HTTPS. HTTPS protege las credenciales y el tráfico.",
                        color = RemoteMuted,
                        style = MaterialTheme.typography.labelSmall
                    )
                    if (usesInsecureRemoteHttp(backendDraft)) {
                        Card(
                            shape = RoundedCornerShape(14.dp),
                            colors = CardDefaults.cardColors(containerColor = Color(0xFFFFF1D6))
                        ) {
                            Column(
                                modifier = Modifier.padding(12.dp),
                                verticalArrangement = Arrangement.spacedBy(3.dp)
                            ) {
                                Text(
                                    text = "HTTP remoto no cifra las comunicaciones",
                                    color = Color(0xFF805317),
                                    fontWeight = FontWeight.SemiBold,
                                    style = MaterialTheme.typography.labelMedium
                                )
                                Text(
                                    text = "Úsalo solo en una red confiable; se recomienda HTTPS.",
                                    color = Color(0xFF805317),
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                        }
                    }
                    Button(
                        onClick = { onSaveBackendUrl(backendDraft) },
                        modifier = Modifier.fillMaxWidth(),
                        enabled = !busy && backendDraft.isNotBlank()
                    ) {
                        Text("Guardar conexión")
                    }
                }
            }
        }
        item {
            Card(
                modifier = Modifier.fillMaxWidth(),
                shape = RoundedCornerShape(22.dp),
                colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(12.dp)
                ) {
                    Text(
                        text = "Apariencia",
                        color = RemoteText,
                        fontWeight = FontWeight.Bold,
                        style = MaterialTheme.typography.titleMedium
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        JRemoteThemeMode.entries.forEach { mode ->
                            FilterChip(
                                selected = themeMode == mode,
                                onClick = { onThemeChange(mode) },
                                label = { Text(mode.label) }
                            )
                        }
                    }
                }
            }
        }
        if (account != null) {
            item {
                Card(
                    modifier = Modifier.fillMaxWidth(),
                    shape = RoundedCornerShape(22.dp),
                    colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surface)
                ) {
                    Column(
                        modifier = Modifier.padding(18.dp),
                        verticalArrangement = Arrangement.spacedBy(12.dp)
                    ) {
                        Text(
                            text = "Cuenta JRemote",
                            color = RemoteText,
                            fontWeight = FontWeight.Bold,
                            style = MaterialTheme.typography.titleMedium
                        )
                        AccountCard(account, loading = false)
                        TextButton(
                            onClick = onSignOut,
                            enabled = !busy,
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Icon(Icons.Outlined.Logout, contentDescription = null)
                            Spacer(Modifier.width(8.dp))
                            Text("Cerrar sesión")
                        }
                    }
                }
            }
        }
        item {
            InfoCard(
                title = "Permisos y privacidad",
                detail = "Las sesiones y la captura de pantalla necesitarán aprobación explícita en Android.",
                icon = Icons.Outlined.Shield
            )
        }
        item {
            Text(
                text = "JRemote para Android · 1.0.0",
                modifier = Modifier.fillMaxWidth(),
                color = RemoteMuted,
                style = MaterialTheme.typography.labelMedium
            )
        }
    }
}

private fun usesInsecureRemoteHttp(value: String): Boolean {
    val uri = try {
        URI(value.trim())
    } catch (_: URISyntaxException) {
        return false
    }
    if (!uri.scheme.equals("http", ignoreCase = true)) return false
    val host = uri.host?.lowercase() ?: return false
    return host != "localhost" &&
        host != "::1" &&
        host != "[::1]" &&
        !Regex("^127(?:\\.\\d{1,3}){3}$").matches(host)
}

@Composable
private fun InfoCard(
    title: String,
    detail: String,
    icon: ImageVector,
    actionLabel: String? = null,
    onAction: (() -> Unit)? = null
) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(20.dp),
        colors = CardDefaults.cardColors(containerColor = RemoteBlueContainer)
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(16.dp),
            verticalAlignment = Alignment.Top
        ) {
            Icon(icon, contentDescription = null, tint = RemoteBlue, modifier = Modifier.size(22.dp))
            Spacer(Modifier.width(12.dp))
            Column(verticalArrangement = Arrangement.spacedBy(5.dp)) {
                Text(title, color = RemoteText, fontWeight = FontWeight.SemiBold)
                Text(detail, color = RemoteMuted, style = MaterialTheme.typography.bodySmall)
                if (actionLabel != null && onAction != null) {
                    TextButton(onClick = onAction) { Text(actionLabel) }
                }
            }
        }
    }
}

@Composable
private fun ErrorCard(message: String, onDismiss: () -> Unit) {
    Card(
        modifier = Modifier.fillMaxWidth(),
        shape = RoundedCornerShape(16.dp),
        colors = CardDefaults.cardColors(containerColor = Color(0xFFFFECEB))
    ) {
        Column(modifier = Modifier.padding(14.dp)) {
            Text(
                text = message,
                color = Color(0xFF9A2F2B),
                style = MaterialTheme.typography.bodySmall
            )
            TextButton(onClick = onDismiss) { Text("Entendido") }
        }
    }
}

@Composable
private fun StatusPill(
    label: String,
    background: Color,
    foreground: Color
) {
    Surface(
        shape = RoundedCornerShape(50),
        color = background,
        contentColor = foreground
    ) {
        Text(
            text = label,
            modifier = Modifier.padding(horizontal = 9.dp, vertical = 5.dp),
            fontSize = 10.sp,
            fontWeight = FontWeight.SemiBold
        )
    }
}
