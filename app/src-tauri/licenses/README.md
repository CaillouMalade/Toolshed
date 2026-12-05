# Licences of the code inside Music Encoder

`THIRD_PARTY_LICENSES.txt` lists every Rust crate compiled into the program and every npm
package bundled into its interface: name, version, the licence each declares, and the licence
and notice texts each carries. Packages that are not plainly permissive, or that carry no
licence text of their own, are listed first with what was checked. `ShantellSans-OFL.txt` is
the licence of the interface's font.

The list is generated during the release build (`npm run licenses`, `app/scripts/licenses.mjs`)
from `Cargo.lock` and `package-lock.json`, so it always matches what that build contains. In the
source repository only this README is committed; the installer carries both files. The engine
and what its first-launch setup downloads are described in `THIRD_PARTY_NOTICES.md` in the
repository.
