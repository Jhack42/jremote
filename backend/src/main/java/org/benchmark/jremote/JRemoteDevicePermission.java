package org.benchmark.jremote;

public enum JRemoteDevicePermission {
    VIEW(1),
    CONTROL(2),
    ADMIN(3);

    private final int level;

    JRemoteDevicePermission(int level) {
        this.level = level;
    }

    public boolean includes(JRemoteDevicePermission required) {
        return level >= required.level;
    }
}
