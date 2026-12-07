package org.benchmark.jremote;

import io.quarkus.hibernate.orm.panache.PanacheEntityBase;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;

import java.time.Instant;

@Entity
@Table(name = "jremote_favorites", schema = "public")
public class JRemoteFavorite extends PanacheEntityBase {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;

    @Column(name = "user_id", nullable = false)
    public Long userId;

    @Column(name = "device_id", nullable = false)
    public Long deviceId;

    @Column(name = "created_at", nullable = false)
    public Instant createdAt;

    public JRemoteFavorite() {
    }
}
