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

import java.time.Instant;

@Entity
@Table(name = "jremote_device_access", schema = "public")
public class JRemoteDeviceAccess extends PanacheEntityBase {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;

    @Column(name = "device_id", nullable = false)
    public Long deviceId;

    @Column(name = "user_id", nullable = false)
    public Long userId;

    @Column(name = "granted_by", nullable = false)
    public Long grantedBy;

    @Enumerated(EnumType.STRING)
    @Column(name = "permission", nullable = false, length = 20)
    public JRemoteDevicePermission permission;

    @Column(name = "granted_at", nullable = false)
    public Instant grantedAt;

    @Column(name = "expires_at")
    public Instant expiresAt;

    @Column(name = "revoked_at")
    public Instant revokedAt;

    public JRemoteDeviceAccess() {
    }
}
