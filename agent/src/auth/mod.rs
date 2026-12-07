use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use keyring::Entry;
use zeroize::Zeroizing;

use crate::error::{AgentError, Result};

const KEYRING_SERVICE: &str = "com.jremote.agent";
const KEYRING_ACCOUNT: &str = "device-credential";
const PORTAL_TOKEN_ACCOUNT: &str = "portal-restore-token";
const PORTAL_STATE_ACCOUNT: &str = "portal-access-state";
const TOKEN_BYTES: usize = 32;

pub fn validate_token(token: &str) -> Result<()> {
    let decoded = Zeroizing::new(
        URL_SAFE_NO_PAD
            .decode(token)
            .map_err(|_| AgentError::InvalidCredentialFormat)?,
    );
    if decoded.len() != TOKEN_BYTES || URL_SAFE_NO_PAD.encode(&*decoded) != token {
        return Err(AgentError::InvalidCredentialFormat);
    }
    Ok(())
}

pub fn store_token(token: &str) -> Result<()> {
    let entry =
        Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).map_err(AgentError::CredentialStore)?;
    entry
        .set_password(token)
        .map_err(AgentError::CredentialStore)
}

pub fn load_token() -> Result<String> {
    let entry =
        Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT).map_err(AgentError::CredentialStore)?;
    match entry.get_password() {
        Ok(token) => Ok(token),
        Err(keyring::Error::NoEntry) => Err(AgentError::CredentialMissing),
        Err(error) => Err(AgentError::CredentialStore(error)),
    }
}

pub fn store_portal_restore_token(token: &str) -> Result<()> {
    let entry =
        Entry::new(KEYRING_SERVICE, PORTAL_TOKEN_ACCOUNT).map_err(AgentError::CredentialStore)?;
    entry
        .set_password(token)
        .map_err(AgentError::CredentialStore)
}

pub fn load_portal_restore_token() -> Result<Option<Zeroizing<String>>> {
    let entry =
        Entry::new(KEYRING_SERVICE, PORTAL_TOKEN_ACCOUNT).map_err(AgentError::CredentialStore)?;
    match entry.get_password() {
        Ok(token) => Ok(Some(Zeroizing::new(token))),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(error) => Err(AgentError::CredentialStore(error)),
    }
}

pub(crate) fn delete_portal_restore_token() -> Result<()> {
    let token =
        Entry::new(KEYRING_SERVICE, PORTAL_TOKEN_ACCOUNT).map_err(AgentError::CredentialStore)?;
    match token.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(error) => Err(AgentError::CredentialStore(error)),
    }
}

pub fn revoke_portal_access() -> Result<()> {
    let state =
        Entry::new(KEYRING_SERVICE, PORTAL_STATE_ACCOUNT).map_err(AgentError::CredentialStore)?;
    state
        .set_password("revoked")
        .map_err(AgentError::CredentialStore)?;

    delete_portal_restore_token()
}

pub(crate) fn set_portal_access_active() -> Result<()> {
    let state =
        Entry::new(KEYRING_SERVICE, PORTAL_STATE_ACCOUNT).map_err(AgentError::CredentialStore)?;
    state
        .set_password("active")
        .map_err(AgentError::CredentialStore)
}

pub(crate) fn portal_access_revoked() -> Result<bool> {
    let state =
        Entry::new(KEYRING_SERVICE, PORTAL_STATE_ACCOUNT).map_err(AgentError::CredentialStore)?;
    match state.get_password() {
        Ok(value) => Ok(value == "revoked"),
        Err(keyring::Error::NoEntry) => Ok(false),
        Err(error) => Err(AgentError::CredentialStore(error)),
    }
}

#[cfg(test)]
mod tests {
    use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};

    use super::validate_token;
    use crate::error::AgentError;

    #[test]
    fn accepts_the_backend_256_bit_url_safe_token_format() {
        let token = URL_SAFE_NO_PAD.encode([7_u8; 32]);
        assert!(validate_token(&token).is_ok());
    }

    #[test]
    fn rejects_short_or_noncanonical_tokens() {
        assert!(matches!(
            validate_token("too-short"),
            Err(AgentError::InvalidCredentialFormat)
        ));
        let padded = format!("{}=", URL_SAFE_NO_PAD.encode([7_u8; 32]));
        assert!(matches!(
            validate_token(&padded),
            Err(AgentError::InvalidCredentialFormat)
        ));
    }
}
