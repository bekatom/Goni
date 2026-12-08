use goni_store::StoreError;
use serde::Serialize;
use specta::Type;

/// What the UI receives when a command fails. Never carries secrets or message bodies.
#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CommandError {
    pub kind: ErrorKind,
    pub message: String,
}

#[derive(Debug, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ErrorKind {
    Invalid,
    NotFound,
    Internal,
}

impl From<StoreError> for CommandError {
    fn from(error: StoreError) -> Self {
        let kind = match &error {
            StoreError::Invalid(_) => ErrorKind::Invalid,
            StoreError::NotFound(_) => ErrorKind::NotFound,
            StoreError::Conflict(_) => ErrorKind::Invalid,
            StoreError::Db(_) => ErrorKind::Internal,
        };
        if matches!(kind, ErrorKind::Internal) {
            tracing::error!(%error, "store error");
        }
        Self { kind, message: error.to_string() }
    }
}

impl CommandError {
    pub fn invalid(message: impl Into<String>) -> Self {
        Self { kind: ErrorKind::Invalid, message: message.into() }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        let message = message.into();
        tracing::error!(%message, "internal error");
        Self { kind: ErrorKind::Internal, message }
    }
}
