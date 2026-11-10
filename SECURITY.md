# Security policy

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's private reporting
instead: open the **Security** tab of this repository and choose **Report a vulnerability**.

Include what you found, how to reproduce it and which version or commit you used. You will get an
answer within 7 days. Once a fix is released, the report is published with credit, unless you
prefer to stay anonymous.

## Supported versions

Only the latest release receives security fixes.

## Scope

Raf runs locally. Relevant problems include, for example: a web page or a crafted file making the
extension or the helper run code, write outside the data folder, or leak saved tabs; the helper
accepting messages from another extension; or data loss caused by a malformed file.
