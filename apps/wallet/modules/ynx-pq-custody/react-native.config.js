// This module is explicitly registered by withYnxPQCustody on both platforms.
// Discovery must not autolink a second owner or re-add it to offline QA.
module.exports = { dependency: { platforms: { android: null, ios: null } } };
