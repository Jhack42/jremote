package org.benchmark.jremote;

import io.quarkus.hibernate.orm.panache.PanacheEntityBase;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.net.InetAddress;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

@Entity
@Table(name = "jremote_devices", schema = "public")
public class JRemoteDevice extends PanacheEntityBase {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;

    @Column(name = "public_id", nullable = false, unique = true)
    public UUID publicId;

    @Column(name = "owner_user_id", nullable = false)
    public Long ownerUserId;

    @Column(name = "device_name", nullable = false, length = 150)
    public String deviceName;

    @Column(name = "hostname", length = 255)
    public String hostname;

    @Column(name = "installation_id", length = 64)
    public String installationId;

    @Enumerated(EnumType.STRING)
    @Column(name = "operating_system", nullable = false, length = 30)
    public JRemoteOperatingSystem operatingSystem;

    @Column(name = "os_version", length = 100)
    public String osVersion;

    @Column(name = "architecture", length = 50)
    public String architecture;

    @Column(name = "agent_version", length = 50)
    public String agentVersion;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    public JRemoteDeviceStatus status;

    @Column(name = "last_seen_at")
    public Instant lastSeenAt;

    @JdbcTypeCode(SqlTypes.INET)
    @Column(name = "last_ip_address", columnDefinition = "inet")
    public InetAddress lastIpAddress;

    @Column(name = "is_enabled", nullable = false)
    public boolean enabled;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "metadata", nullable = false, columnDefinition = "jsonb")
    public Map<String, Object> metadata = new LinkedHashMap<>();

    @Column(name = "created_at", nullable = false)
    public Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    public Instant updatedAt;

    public JRemoteDevice() {
    }
}
