package org.benchmark.jremote;

import io.quarkus.hibernate.orm.panache.PanacheEntityBase;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

@Entity
@Table(name = "jremote_connection_sessions", schema = "public")
public class JRemoteConnectionSession extends PanacheEntityBase {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;

    @Column(name = "public_id", nullable = false, unique = true)
    public UUID publicId;

    @Column(name = "requester_user_id", nullable = false)
    public Long requesterUserId;

    @Column(name = "source_device_id")
    public Long sourceDeviceId;

    @Column(name = "target_device_id", nullable = false)
    public Long targetDeviceId;

    @Column(name = "status", nullable = false, length = 20)
    public String status;

    @Column(name = "transport", nullable = false, length = 20)
    public String transport;

    @Column(name = "failure_reason")
    public String failureReason;

    @Column(name = "termination_reason", length = 100)
    public String terminationReason;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt;

    @Column(name = "connected_at")
    public Instant connectedAt;

    @Column(name = "ended_at")
    public Instant endedAt;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "metadata", nullable = false, columnDefinition = "jsonb")
    public Map<String, Object> metadata = new LinkedHashMap<>();

    public JRemoteConnectionSession() {
    }
}
