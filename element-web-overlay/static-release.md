# Keep the Element entry point on one build

Publish the `index.html` from the same build as its `bundle.js`, `bundle.css`, and theme stylesheets. Keep every hashed asset URL that the generated index references; do not rewrite bundled CSS to an earlier revision during an incremental publish. Relative application URLs, login setup, and user-selected themes do not change.

The build calls `check-static-cohort.py` to reject a mixed entry point or missing entry assets. A server repair can switch just `index.html` when all of the matching assets already exist: verify each asset from the container and HTTPS origin, replace the entry atomically, and reread it from the origin. If verification fails, restore the exact previous entry. Do not restart Element just to update this static file.
