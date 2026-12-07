package org.benchmark.auth;

import io.quarkus.hibernate.orm.panache.PanacheEntityBase;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.PreUpdate;
import jakarta.persistence.Table;

import java.time.LocalDate;
import java.time.LocalDateTime;

@Entity
@Table(name = "\"user\"", schema = "public")
public class UserAccount extends PanacheEntityBase {
    @Id
    @GeneratedValue(strategy = GenerationType.IDENTITY)
    public Long id;

    @Column(name = "nombre_usuario", nullable = false, unique = true, length = 100)
    public String username;

    @Column(name = "correo", nullable = false, unique = true, length = 255)
    public String email;

    @Column(name = "contrasena", length = 255)
    public String passwordHash;

    @Column(name = "nombre", length = 100)
    public String firstName;

    @Column(name = "apellido", length = 100)
    public String lastName;

    @Column(name = "url_avatar", length = 500)
    public String picture;

    @Column(name = "correo_verificado", nullable = false)
    public boolean emailVerified;

    @Column(name = "habilitado", nullable = false)
    public boolean enabled;

    @Column(name = "bloqueado", nullable = false)
    public boolean blocked;

    @Column(name = "intentos_fallidos", nullable = false)
    public int failedAttempts;

    @Column(name = "fecha_bloqueo")
    public LocalDateTime blockedAt;

    @Column(name = "token_verificacion", length = 255)
    public String verificationToken;

    @Column(name = "token_verificacion_expira")
    public LocalDateTime verificationExpiresAt;

    @Column(name = "fecha_creacion", nullable = false, updatable = false)
    public LocalDateTime createdAt;

    @Column(name = "fecha_actualizacion")
    public LocalDateTime updatedAt;

    @Column(name = "ultimo_acceso")
    public LocalDateTime lastAccessAt;

    @Column(name = "creado_por", length = 100)
    public String createdBy;

    @Column(name = "actualizado_por", length = 100)
    public String updatedBy;

    @Column(name = "fecha_nacimiento")
    public LocalDate birthDate;

    public UserAccount() {
    }

    @PreUpdate
    void updateTimestamp() {
        updatedAt = LocalDateTime.now();
    }
}
