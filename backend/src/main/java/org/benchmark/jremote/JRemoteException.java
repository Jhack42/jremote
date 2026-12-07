package org.benchmark.jremote;

public final class JRemoteException extends RuntimeException {
    private final int status;

    public JRemoteException(int status, String message) {
        super(message);
        this.status = status;
    }

    public int status() {
        return status;
    }
}
