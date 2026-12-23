# Events

[Handbook](../README.md) / [01. Create an event and answer it](01-events.md)

Before CU-058, port 8110 and the four operations existed only in the contract.
Now the local launcher migrates a dedicated PostgreSQL database, starts Events
and passes its address to APISIX. Existing Groups and Identity data stay in their services.
[Run and test the API](../../services/events/README.md).
