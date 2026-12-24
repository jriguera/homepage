# aMule Widget

## aMule Widget Summary

The widget follows the standard homepage-dashboard pattern:

```
src/widgets/amule/
├── component.jsx    # React component (UI)
├── widget.js        # Widget configuration
└── proxy.js         # API proxy handler
```

This widget integrates with aMule, a multi-platform P2P client, using the
[amule-ec-node](https://github.com/got3nks/amule-ec-node) library to communicate
directly with aMule's External Connections (EC) protocol. It:

1. Establishes a TCP connection to aMule's EC port (default 4712)
2. Parses the `server` parameter (format: `hostname:port` or `ip:port`)
3. Authenticates using the EC password (SRP-6a on aMule 3.3+, the legacy challenge on older cores)
   over an encrypted channel when the core supports it (aMule 3.1+)
4. Fetches statistics using EC protocol commands:
   - `getStats()` - Gets download/upload speeds
   - `getDownloadQueue()` - Gets the detailed download file list and status

## Configuration

Add the following configuration to your `services.yaml`:

```yaml
- aMule:
    icon: a-mule.png
    href: http://localhost:4711
    description: aMule P2P Client
    widget:
      type: amule
      server: localhost:4712
      password: your-ec-password
      encryption: require # optional: require (default), prefer or off
      legacyAuth: false # optional: allow pre-SRP authentication for this host
```

**Important:**

- The `server` should be in the format `hostname:port` or `ip:port` (default port: 4712)
- The `href` points to the web interface (port 4711) for clicking through
- The `password` is the EC password, not the web interface password
- Port can be omitted if using default: `server: localhost` (assumes 4712)

### Authentication and encryption (amule-ec-node v3)

The defaults are the most secure settings and only work out of the box with
aMule 3.3+ (SRP), or with aMule 3.1 - 3.2 on loopback. Older or remote cores need
one or both options relaxed:

| aMule core              | Widget settings                          |
| ----------------------- | ---------------------------------------- |
| 3.3+ (SRP)              | defaults                                 |
| 3.1.0 - 3.2.x, loopback | defaults                                 |
| 3.1.0 - 3.2.x, remote   | `legacyAuth: true`                       |
| 2.3.3 - 3.0.1, loopback | `encryption: prefer`                     |
| 2.3.3 - 3.0.1, remote   | `encryption: prefer`, `legacyAuth: true` |

- `encryption`: `require` refuses cores that cannot encrypt the EC channel,
  `prefer` encrypts when the core supports it, `off` never encrypts (pre-3.1 only).
- `legacyAuth`: allows the pre-SRP password challenge for the configured host.
  It is refused by default for non-loopback hosts because it can be cracked
  offline by whoever controls the connection.

### 1. Configure aMule

1. Open aMule
2. Go to **Preferences** → **Remote Controls**
3. Check **"Accept External Connections"**
4. Set **Port**: `4712` (default)
5. Set **Password**: Choose a secure password (this will be your EC password)
6. Click **OK** and restart aMule

### 2. Configure Homepage

Edit your `services.yaml`:

```yaml
- aMule:
    icon: a-mule.png
    href: http://localhost:4711
    description: aMule P2P Download Manager
    widget:
      type: amule
      server: localhost:4712
      password: your-ec-password
```

## Widget Fields

The widget displays the following information:

- **Download**: Current download speed (in bits/sec)
- **Upload**: Current upload speed (in bits/sec)
- **Downloading**: Number of files currently being downloaded
- **Queue**: Number of files queued

## Prerequisites

### 1. Enable aMule External Connections

1. Open aMule preferences
2. Go to "Remote Controls" section
3. Enable "Accept External Connections"
4. Set the port (default is 4712)
5. Set the EC password (this is what you'll use in the widget configuration)
6. Apply and restart aMule

### 2. Network Access

Make sure your Homepage instance can reach aMule's EC port:

- If running in Docker, ensure proper network configuration
- Check firewall rules if running on a different machine

## API Integration

This widget uses the `amule-ec-node` library which implements aMule's External Connections (EC) protocol. It:

1. Establishes a TCP connection to aMule's EC port (default 4712)
2. Authenticates using the EC password (SRP or legacy challenge, handled by the library)
3. Fetches statistics using EC protocol commands:
   - `getStats()` - Gets download/upload speeds
   - `getDownloadQueue()` - Gets the detailed download file list and status

A fresh connection is opened per request (auto-reconnect disabled, 10s request timeout)
and closed afterwards, including after a failed handshake, to avoid leaking sockets.

## Technical Details

### Server Format

The `server` parameter accepts:

- Full format: `hostname:port` or `ip:port` (e.g., `192.168.1.100:4712`)
- Short format: `hostname` or `ip` (assumes default port 4712)

### Data Extraction

- **Download/Upload Speeds**: Retrieved from the `EC_TAG_STATS_DL_SPEED` and `EC_TAG_STATS_UL_SPEED` fields (bytes/s) returned by `getStats()`
- **File Counts**: Calculated from the download queue using `getDownloadQueue()`:
  - **Downloading**: Files with `speed > 0` (actively transferring)
  - **Queue**: Files with `speed === 0` (paused or waiting)

### Error Handling

- Missing password returns a 400 error
- Connection failures return a 500 error
- All errors are logged for debugging

## Troubleshooting

### "Failed to connect to aMule"

- Verify aMule is running and EC is enabled
- Check the port number (should be 4712 by default)
- Verify the password matches your EC password in aMule
- Check network connectivity and firewall rules
- If the log mentions SRP / `allowLegacyAuth` or encryption, the core is older
  than the defaults allow: set `legacyAuth` and/or `encryption` (see the table above)

### "aMule password is required"

- Make sure you've added the `password` field to your widget configuration

### Incorrect File Counts

- The widget uses each download's `speed` to determine if a file is actively downloading
- Files with speed > 0 are counted as "downloading"
- Files with speed = 0 are counted as "queue" (paused/waiting)
- If counts seem wrong, check if files are actually transferring data in aMule

## aMule Integration Details

The widget uses the **amule-ec-node** library (https://github.com/got3nks/amule-ec-node) which:

- Connects directly to aMule's External Connections (EC) protocol via TCP
- Default EC port: 4712 (not the web interface port 4711)
- Authentication: EC password (SRP-6a or legacy challenge, optionally over an encrypted channel)
- Protocol: Custom binary protocol (not HTTP/REST)

## Related Resources

- [aMule Official Site](http://www.amule.org/)
- [amule-ec-node GitHub](https://github.com/got3nks/amule-ec-node)
- [Homepage Dashboard](https://gethomepage.dev/)
- [aMule EC Protocol](http://wiki.amule.org/wiki/External_Connections)
