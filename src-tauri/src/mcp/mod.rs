//! An opt-in Model Context Protocol server, so other tools on this computer
//! (an agent, an editor, the `imgimg` CLI) can generate into the library.
//!
//! It is off until the user turns it on, listens on the loopback interface
//! only, and every request must carry the bearer token from the settings
//! file. Requests that come from a web page (an `Origin` header) or that name
//! a non-loopback host are refused, which rules out DNS-rebinding attacks.

pub mod backend;
pub mod controller;
pub mod http;
pub mod protocol;
pub mod settings;
