# ssdev

ssdev manages Docker-based development environments for Silverstripe projects and modules.

## Language

**Container utility**:
ssdev-authored code that executes inside an ssdev container.
_Avoid_: helper, tool script

**Container proxy**:
The `ssdev` command available inside a coding-agent container; it runs commands in the application directory and dispatches container-safe operations.
_Avoid_: wrapper, shell proxy

**Module provisioning**:
Creating or updating the managed Silverstripe instance for a module-mode environment.
_Avoid_: module setup, module installation

**Readiness probe**:
A read-only check that reports whether part of an environment is ready.
_Avoid_: health check
