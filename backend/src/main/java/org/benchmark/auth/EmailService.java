package org.benchmark.auth;

import io.quarkus.mailer.Mail;
import io.quarkus.mailer.Mailer;
import jakarta.annotation.PostConstruct;
import jakarta.enterprise.context.ApplicationScoped;
import jakarta.inject.Inject;
import org.eclipse.microprofile.config.inject.ConfigProperty;
import org.jboss.logging.Logger;

import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

@ApplicationScoped
public class EmailService {
    private static final Logger LOG = Logger.getLogger(EmailService.class);

    @Inject
    Mailer mailer;

    @ConfigProperty(name = "quarkus.mailer.host")
    String smtpHost;

    @ConfigProperty(name = "quarkus.mailer.port")
    int smtpPort;

    @ConfigProperty(name = "quarkus.mailer.username", defaultValue = "")
    String smtpUsername;

    @ConfigProperty(name = "quarkus.mailer.password", defaultValue = "")
    String smtpPassword;

    @ConfigProperty(name = "quarkus.mailer.login")
    String smtpLogin;

    @ConfigProperty(name = "quarkus.mailer.auth-methods", defaultValue = "")
    String smtpAuthMethods;

    @ConfigProperty(name = "quarkus.mailer.start-tls")
    String smtpStartTls;

    @ConfigProperty(name = "quarkus.mailer.mock")
    boolean smtpMock;

    @ConfigProperty(name = "quarkus.mailer.from")
    String from;

    @ConfigProperty(name = "auth.frontend-origin")
    String frontendOrigin;

    @PostConstruct
    void logSmtpConfiguration() {
        LOG.infof("SMTP config: host=%s port=%d usernameConfigured=%s passwordConfigured=%s "
                        + "login=%s authMethods=%s startTls=%s mock=%s",
                smtpHost, smtpPort, configured(smtpUsername), configured(smtpPassword),
                smtpLogin, smtpAuthMethods, smtpStartTls, smtpMock);
    }

    public void sendVerification(String email, String username, String token) {
        String link = primaryFrontendOrigin() + "/email-redirect?type=verify-email&token="
                + URLEncoder.encode(token, StandardCharsets.UTF_8);
        String name = escapeHtml(username);
        String body = "<h2>¡Hola " + name + "!</h2>"
                + "<p>Gracias por registrarte. Para completar tu registro, verifica tu correo electrónico:</p>"
                + button(link, "Verificar correo")
                + "<p>Este enlace expirará en 24 horas. Si no creaste esta cuenta, puedes ignorar este correo.</p>";
        send("verification", Mail.withHtml(email, "Verifica tu correo electrónico - Luna Market",
                htmlEmail("Verifica tu correo electrónico", body)).setFrom(from));
    }

    public void sendPasswordReset(String email, String username, String token, String requestFrontendOrigin) {
        String link = normalizeFrontendOrigin(requestFrontendOrigin) + "/email-redirect?type=reset-password&token="
                + URLEncoder.encode(token, StandardCharsets.UTF_8);
        String name = escapeHtml(username);
        String body = "<h2>¡Hola " + name + "!</h2>"
                + "<p>Recibimos una solicitud para restablecer la contraseña de tu cuenta.</p>"
                + button(link, "Restablecer contraseña")
                + "<p><strong>Este enlace expirará en 1 hora.</strong></p>"
                + "<p>Si no solicitaste restablecer tu contraseña, puedes ignorar este correo.</p>";
        send("password-reset", Mail.withHtml(email, "Recuperación de contraseña - Luna Market",
                htmlEmail("Recuperación de contraseña", body)).setFrom(from));
    }

    private void send(String type, Mail mail) {
        LOG.infof("Sending %s email via SMTP %s:%d (login=%s, authMethods=%s, startTls=%s, mock=%s)",
                type, smtpHost, smtpPort, smtpLogin, smtpAuthMethods, smtpStartTls, smtpMock);
        try {
            mailer.send(mail);
            LOG.infof("SMTP email sent successfully: type=%s", type);
        } catch (RuntimeException e) {
            LOG.error("SMTP email send failed: type=" + type
                    + ", host=" + smtpHost
                    + ", port=" + smtpPort
                    + ", login=" + smtpLogin
                    + ", authMethods=" + smtpAuthMethods
                    + ", startTls=" + smtpStartTls
                    + ", causes=" + causeSummary(e), e);
            throw e;
        }
    }

    private String causeSummary(Throwable exception) {
        StringBuilder summary = new StringBuilder();
        Throwable cause = exception;
        while (cause != null) {
            if (!summary.isEmpty()) {
                summary.append(" -> ");
            }
            summary.append(cause.getClass().getSimpleName());
            if (cause.getMessage() != null && !cause.getMessage().isBlank()) {
                summary.append(": ").append(cause.getMessage());
            }
            if (cause.getCause() == cause) {
                break;
            }
            cause = cause.getCause();
        }
        return summary.toString();
    }

    private boolean configured(String value) {
        return value != null && !value.isBlank();
    }

    private String htmlEmail(String title, String body) {
        return "<!DOCTYPE html><html><head><meta charset=\"UTF-8\"><title>" + escapeHtml(title)
                + "</title><style>body{font-family:Arial,sans-serif;line-height:1.6;color:#333}"
                + ".container{max-width:600px;margin:0 auto;padding:20px}"
                + ".header{background:linear-gradient(135deg,#667eea,#764ba2);color:white;padding:30px;text-align:center;border-radius:10px 10px 0 0}"
                + ".content{background:#f9f9f9;padding:30px;border-radius:0 0 10px 10px}"
                + ".button{display:inline-block;padding:15px 30px;background:linear-gradient(135deg,#667eea,#764ba2);color:white;text-decoration:none;border-radius:5px;margin:20px 0}"
                + ".footer{text-align:center;margin-top:20px;color:#666;font-size:12px}</style></head>"
                + "<body><div class=\"container\"><div class=\"header\"><h1>Luna Market</h1><p>"
                + escapeHtml(title) + "</p></div><div class=\"content\">" + body
                + "</div><div class=\"footer\"><p>© 2025 Luna Market. Todos los derechos reservados.</p>"
                + "</div></div></body></html>";
    }

    private String button(String url, String label) {
        return "<p style=\"text-align:center\"><a class=\"button\" href=\"" + escapeHtml(url)
                + "\" rel=\"noopener noreferrer\" target=\"_blank\">" + escapeHtml(label) + "</a></p>"
                + "<p>Si el botón no funciona, copia este enlace en tu navegador:</p><p>"
                + escapeHtml(url) + "</p>";
    }

    private String normalizeFrontendOrigin(String origin) {
        return origin.trim().replaceAll("/+$", "");
    }

    private String primaryFrontendOrigin() {
        return normalizeFrontendOrigin(frontendOrigin.split(",", 2)[0]);
    }

    private String escapeHtml(String value) {
        return value.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("\"", "&quot;").replace("'", "&#39;");
    }
}
