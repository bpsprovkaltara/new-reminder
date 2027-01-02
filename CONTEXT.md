# WhatsApp senders

These terms describe the [multi-bot model](docs/adr/0009-whatsapp-sender-identity.md). The [project glossary](GLOSSARY.md) defines reminders, notifications and their recipients.

## Language

**Bot** is a WhatsApp account identified by its phone number. Reconnecting the same account preserves its identity.

**Active bot** is a bot enabled by an administrator. An active bot can temporarily lose its WhatsApp connection.

**Disabled bot** is a bot an administrator has taken out of service. It retains its assignments and has no active conversations or deliveries while disabled.

**Primary bot** is the account designated for messages with no assigned sender, such as system health reports.

**Sending bot** is the account chosen to deliver a message. An organizational reminder has one sending bot for all its recipients.

**Verified contact for a bot** is a registered employee whose phone number has sent a WhatsApp message to that bot. The same employee can be a verified contact for one bot and a cold contact for another.

**Outreach restriction** is a temporary block on messages from a particular bot to a particular recipient. A verified contact can still be subject to a restriction.

**Reminder occurrence** is one scheduled instance of a reminder, including the initial message and any follow-ups for that schedule. Tomorrow’s daily reminder is a new occurrence.
