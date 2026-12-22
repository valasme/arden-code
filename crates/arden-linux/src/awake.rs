//! Keeping the computer, and its screen, awake while an agent works (#423, ADR 0111).
//!
//! Linux has no one way to ask: each desktop's own power manager decides about sleep, and hears the
//! request on the D-Bus service it chose. Every request ends with the connection that made it, so
//! nothing keeps the computer awake once Arden Code is gone, however it ended.

use arden_core::APP_NAME;
use gtk::gio::prelude::*;
use gtk::gio::{self, BusType, Cancellable, DBusCallFlags, DBusConnection, UnixFDList};
use gtk::glib;

/// How long a service gets to answer, in milliseconds.
const WAIT: i32 = 5_000;

/// What GNOME's session manager is asked not to do, as its `Inhibit` numbers them.
const SUSPEND: u32 = 4;
const COUNT_AS_IDLE: u32 = 8;

/// A service that takes such a request and answers with a cookie, which ends the request.
struct Service {
    name: &'static str,
    path: &'static str,
    interface: &'static str,
    release: &'static str,
}

/// GNOME's, Cinnamon's and MATE's, for both the computer and the screen.
const SESSION_MANAGER: Service = Service {
    name: "org.gnome.SessionManager",
    path: "/org/gnome/SessionManager",
    interface: "org.gnome.SessionManager",
    release: "Uninhibit",
};

/// KDE's, Xfce's and `LXQt`'s, for the computer.
const POWER_MANAGEMENT: Service = Service {
    name: "org.freedesktop.PowerManagement",
    path: "/org/freedesktop/PowerManagement/Inhibit",
    interface: "org.freedesktop.PowerManagement.Inhibit",
    release: "UnInhibit",
};

/// KDE's and most others', for the screen.
const SCREEN_SAVER: Service = Service {
    name: "org.freedesktop.ScreenSaver",
    path: "/org/freedesktop/ScreenSaver",
    interface: "org.freedesktop.ScreenSaver",
    release: "UnInhibit",
};

const LOGIND: &str = "org.freedesktop.login1";

/// A request a service took, which ends when it is dropped.
enum Request {
    Cookie {
        connection: DBusConnection,
        service: &'static Service,
        cookie: u32,
    },
    /// logind's: it stands for as long as the file it answered with is open.
    File { _open: UnixFDList },
}

impl Drop for Request {
    fn drop(&mut self) {
        let Self::Cookie {
            connection,
            service,
            cookie,
        } = self
        else {
            return;
        };
        let released = call(
            connection,
            service,
            service.release,
            &(*cookie,).to_variant(),
        );
        if let Err(reason) = released {
            // A service that is gone holds nothing any more.
            tracing::debug!(%reason, "a request to stay awake could not be taken back");
        }
    }
}

/// Keeps the computer awake, and its screen when asked to, until it is dropped.
pub struct Hold {
    _requests: Vec<Request>,
}

/// Keeps the computer from going to sleep by itself, and its screen from turning off when
/// `screen_too`, until the [`Hold`] is dropped. `reason` is what the desktop shows the person.
/// The person's own Sleep, the lid and the power button work all the same.
///
/// # Errors
///
/// Returns what each service answered, when none takes the request.
pub fn hold(screen_too: bool, reason: &str) -> Result<Hold, String> {
    hold_on(&connect, screen_too, reason)
}

fn connect(bus: BusType) -> Result<DBusConnection, String> {
    let connection =
        gio::bus_get_sync(bus, Cancellable::NONE).map_err(|error| error.message().to_owned())?;
    if bus == BusType::System {
        // GLib ends the app with a shared bus by default. The system's is only asked this.
        connection.set_exit_on_close(false);
    }
    Ok(connection)
}

/// [`hold`], on the buses `connect` gives.
fn hold_on(
    connect: &dyn Fn(BusType) -> Result<DBusConnection, String>,
    screen_too: bool,
    reason: &str,
) -> Result<Hold, String> {
    let session = connect(BusType::Session);
    let ask = |service: &'static Service, asked: glib::Variant| match &session {
        Ok(connection) => inhibit(connection, service, &asked),
        Err(error) => Err(format!("{}: {error}", service.name)),
    };

    let flags = if screen_too {
        SUSPEND | COUNT_AS_IDLE
    } else {
        SUSPEND
    };
    let mut refused = Vec::new();
    match ask(
        &SESSION_MANAGER,
        (APP_NAME, 0_u32, reason, flags).to_variant(),
    ) {
        Ok(request) => {
            return Ok(Hold {
                _requests: vec![request],
            });
        }
        Err(error) => refused.push(error),
    }

    let mut requests = Vec::new();
    let services: &[&'static Service] = if screen_too {
        &[&POWER_MANAGEMENT, &SCREEN_SAVER]
    } else {
        &[&POWER_MANAGEMENT]
    };
    for service in services {
        match ask(service, (APP_NAME, reason).to_variant()) {
            Ok(request) => requests.push(request),
            Err(error) => refused.push(error),
        }
    }
    if requests.len() < services.len() {
        match connect(BusType::System).and_then(|system| not_idle(&system, reason)) {
            Ok(request) => requests.push(request),
            Err(error) => {
                refused.push(format!("{LOGIND}: {error}"));
                if !requests.is_empty() {
                    tracing::warn!(reason = %refused.join("; "), "the desktop took only part of the request to stay awake");
                }
            }
        }
    }
    if requests.is_empty() {
        return Err(refused.join("; "));
    }
    Ok(Hold {
        _requests: requests,
    })
}

/// Asks `service` for what `asked` says.
fn inhibit(
    connection: &DBusConnection,
    service: &'static Service,
    asked: &glib::Variant,
) -> Result<Request, String> {
    let answer = call(connection, service, "Inhibit", asked)
        .map_err(|error| format!("{}: {error}", service.name))?;
    let (cookie,) = answer
        .get::<(u32,)>()
        .ok_or_else(|| format!("{}: answered {answer}", service.name))?;
    Ok(Request::Cookie {
        connection: connection.clone(),
        service,
        cookie,
    })
}

fn call(
    connection: &DBusConnection,
    service: &Service,
    method: &str,
    parameters: &glib::Variant,
) -> Result<glib::Variant, String> {
    connection
        .call_sync(
            Some(service.name),
            service.path,
            service.interface,
            method,
            Some(parameters),
            None,
            // One that is not running is not the desktop's: it is not started for this.
            DBusCallFlags::NO_AUTO_START,
            WAIT,
            Cancellable::NONE,
        )
        .map_err(|error| error.message().to_owned())
}

/// Asks logind not to count the person as away, which what decides about sleep and the screen
/// without a desktop's power manager follows, such as hypridle and logind itself. It keeps the
/// screen on as well: there is no finer request. Its `sleep` lock is no way out: it would stop the
/// person's own Sleep too.
fn not_idle(system: &DBusConnection, reason: &str) -> Result<Request, String> {
    let (_, open) = system
        .call_with_unix_fd_list_sync(
            Some(LOGIND),
            "/org/freedesktop/login1",
            "org.freedesktop.login1.Manager",
            "Inhibit",
            Some(&("idle", APP_NAME, reason, "block").to_variant()),
            None,
            DBusCallFlags::NO_AUTO_START,
            WAIT,
            UnixFDList::NONE,
            Cancellable::NONE,
        )
        .map_err(|error| error.message().to_owned())?;
    Ok(Request::File { _open: open })
}

#[cfg(test)]
mod tests {
    use std::io::Read;
    use std::os::unix::net::UnixStream;
    use std::sync::mpsc::{self, Receiver};
    use std::time::Duration;

    use gtk::gio::{DBusConnectionFlags, DBusMethodInvocation, DBusNodeInfo};

    use super::*;
    use crate::test_bus::Bus;

    const GNOME: &str = "org.gnome.SessionManager";
    const POWER: &str = "org.freedesktop.PowerManagement";
    const SCREEN: &str = "org.freedesktop.ScreenSaver";
    const LOGIND: &str = "org.freedesktop.login1";

    const INTERFACES: &str = r#"
    <node>
      <interface name="org.gnome.SessionManager">
        <method name="Inhibit">
          <arg type="s" direction="in"/><arg type="u" direction="in"/>
          <arg type="s" direction="in"/><arg type="u" direction="in"/>
          <arg type="u" direction="out"/>
        </method>
        <method name="Uninhibit"><arg type="u" direction="in"/></method>
      </interface>
      <interface name="org.freedesktop.PowerManagement.Inhibit">
        <method name="Inhibit">
          <arg type="s" direction="in"/><arg type="s" direction="in"/>
          <arg type="u" direction="out"/>
        </method>
        <method name="UnInhibit"><arg type="u" direction="in"/></method>
      </interface>
      <interface name="org.freedesktop.ScreenSaver">
        <method name="Inhibit">
          <arg type="s" direction="in"/><arg type="s" direction="in"/>
          <arg type="u" direction="out"/>
        </method>
        <method name="UnInhibit"><arg type="u" direction="in"/></method>
      </interface>
      <interface name="org.freedesktop.login1.Manager">
        <method name="Inhibit">
          <arg type="s" direction="in"/><arg type="s" direction="in"/>
          <arg type="s" direction="in"/><arg type="s" direction="in"/>
          <arg type="h" direction="out"/>
        </method>
      </interface>
    </node>"#;

    /// A bus of its own with the services of one desktop on it, which note what they are asked.
    struct Desktop {
        bus: Bus,
        heard: Receiver<String>,
        serving: glib::MainLoop,
    }

    impl Desktop {
        fn with(services: &[&str]) -> Self {
            let bus = Bus::start();
            let (note, heard) = mpsc::channel();
            let (ready, serves) = mpsc::channel();
            let at = bus.address().to_owned();
            let services: Vec<String> = services.iter().map(|&name| name.to_owned()).collect();
            std::thread::spawn(move || {
                let context = glib::MainContext::new();
                let serving = glib::MainLoop::new(Some(&context), false);
                context
                    .with_thread_default(|| {
                        let connection = connected(&at);
                        for service in &services {
                            serve(&connection, service, note.clone());
                        }
                        ready.send(serving.clone()).expect("the test waits");
                        serving.run();
                    })
                    .expect("the context is this thread's");
            });
            let serving = serves
                .recv_timeout(Duration::from_secs(10))
                .expect("the services are there");
            Self {
                bus,
                heard,
                serving,
            }
        }

        fn hold(&self, screen_too: bool) -> Result<Hold, String> {
            let connection = connected(self.bus.address());
            hold_on(
                &move |_| Ok(connection.clone()),
                screen_too,
                "An agent is working",
            )
        }

        /// The next `count` things the services heard.
        fn heard(&self, count: usize) -> Vec<String> {
            (0..count)
                .map(|_| {
                    self.heard
                        .recv_timeout(Duration::from_secs(10))
                        .expect("a service hears something")
                })
                .collect()
        }

        fn heard_nothing_more(&self) -> bool {
            self.heard.recv_timeout(Duration::from_millis(100)).is_err()
        }
    }

    impl Drop for Desktop {
        fn drop(&mut self) {
            self.serving.quit();
        }
    }

    fn connected(address: &str) -> DBusConnection {
        DBusConnection::for_address_sync(
            address,
            DBusConnectionFlags::AUTHENTICATION_CLIENT
                | DBusConnectionFlags::MESSAGE_BUS_CONNECTION,
            None,
            Cancellable::NONE,
        )
        .expect("the bus takes a connection")
    }

    /// Serves `service` as its desktop does. Every request gets the cookie 7, and logind's a file
    /// that stays open for as long as the request stands.
    fn serve(connection: &DBusConnection, service: &str, note: mpsc::Sender<String>) {
        let (path, interface) = match service {
            GNOME => ("/org/gnome/SessionManager", GNOME),
            POWER => (
                "/org/freedesktop/PowerManagement/Inhibit",
                "org.freedesktop.PowerManagement.Inhibit",
            ),
            SCREEN => ("/org/freedesktop/ScreenSaver", SCREEN),
            LOGIND => ("/org/freedesktop/login1", "org.freedesktop.login1.Manager"),
            other => panic!("no desktop has {other}"),
        };
        let described = DBusNodeInfo::for_xml(INTERFACES).expect("the interfaces");
        let described = described.lookup_interface(interface).expect("its own");
        let name = service.to_owned();
        connection
            .register_object(
                path,
                &described,
                move |_, _, _, _, method, asked, invocation: DBusMethodInvocation| {
                    note.send(format!("{name} {method} {}", asked.print(false)))
                        .expect("the test listens");
                    if name == LOGIND {
                        let (theirs, mut ours) = UnixStream::pair().expect("a pair");
                        let files = UnixFDList::from_array([theirs]);
                        invocation.return_value_with_unix_fd_list(
                            Some(&(glib::variant::Handle(0),).to_variant()),
                            Some(&files),
                        );
                        drop(files);
                        let note = note.clone();
                        std::thread::spawn(move || {
                            let _ = ours.read(&mut [0]);
                            let _ = note.send(format!("{LOGIND} let go"));
                        });
                    } else if method == "Inhibit" {
                        invocation.return_value(Some(&(7_u32,).to_variant()));
                    } else {
                        invocation.return_value(None);
                    }
                },
                |_, _, _, _, _| unreachable!("they have no properties"),
                |_, _, _, _, _, _| false,
            )
            .expect("the object is there");
        connection
            .call_sync(
                Some("org.freedesktop.DBus"),
                "/org/freedesktop/DBus",
                "org.freedesktop.DBus",
                "RequestName",
                Some(&(service, 0_u32).to_variant()),
                None,
                DBusCallFlags::NONE,
                10_000,
                Cancellable::NONE,
            )
            .expect("the name is its own");
    }

    #[test]
    fn gnome_is_asked_not_to_suspend_and_for_the_screen_not_to_count_as_idle_either() {
        let gnome = Desktop::with(&[GNOME, SCREEN, LOGIND]);

        for (screen_too, flags) in [(false, 4), (true, 12)] {
            let hold = gnome.hold(screen_too).expect("held");
            assert_eq!(
                gnome.heard(1),
                [format!(
                    "{GNOME} Inhibit ('Arden Code', 0, 'An agent is working', {flags})"
                )]
            );
            assert!(gnome.heard_nothing_more());
            drop(hold);
            assert_eq!(gnome.heard(1), [format!("{GNOME} Uninhibit (7,)")]);
        }
    }

    #[test]
    fn kde_is_asked_for_the_computer_and_for_the_screen_apart() {
        let kde = Desktop::with(&[POWER, SCREEN, LOGIND]);

        let hold = kde.hold(false).expect("held");
        assert_eq!(
            kde.heard(1),
            [format!(
                "{POWER} Inhibit ('Arden Code', 'An agent is working')"
            )]
        );
        assert!(kde.heard_nothing_more());
        drop(hold);
        assert_eq!(kde.heard(1), [format!("{POWER} UnInhibit (7,)")]);

        let hold = kde.hold(true).expect("held");
        assert_eq!(
            kde.heard(2),
            [
                format!("{POWER} Inhibit ('Arden Code', 'An agent is working')"),
                format!("{SCREEN} Inhibit ('Arden Code', 'An agent is working')"),
            ]
        );
        assert!(kde.heard_nothing_more());
        drop(hold);
        assert_eq!(
            kde.heard(2),
            [
                format!("{POWER} UnInhibit (7,)"),
                format!("{SCREEN} UnInhibit (7,)"),
            ]
        );
    }

    #[test]
    fn a_desktop_without_a_power_manager_is_reached_through_logind_which_never_blocks_sleep_itself()
    {
        let plain = Desktop::with(&[LOGIND]);

        for screen_too in [false, true] {
            let hold = plain.hold(screen_too).expect("held");
            assert_eq!(
                plain.heard(1),
                [format!(
                    "{LOGIND} Inhibit ('idle', 'Arden Code', 'An agent is working', 'block')"
                )]
            );
            assert!(plain.heard_nothing_more());
            drop(hold);
            assert_eq!(plain.heard(1), [format!("{LOGIND} let go")]);
        }
    }

    #[test]
    fn a_power_manager_without_a_screen_service_leaves_the_screen_to_logind() {
        let xfce = Desktop::with(&[POWER, LOGIND]);

        let hold = xfce.hold(true).expect("held");

        assert_eq!(
            xfce.heard(2),
            [
                format!("{POWER} Inhibit ('Arden Code', 'An agent is working')"),
                format!("{LOGIND} Inhibit ('idle', 'Arden Code', 'An agent is working', 'block')"),
            ]
        );
        drop(hold);
    }

    #[test]
    fn a_desktop_that_offers_no_way_says_so() {
        let bare = Desktop::with(&[]);

        for screen_too in [false, true] {
            let Err(reason) = bare.hold(screen_too) else {
                panic!("nothing could have held it");
            };
            for service in [GNOME, POWER, LOGIND] {
                assert!(reason.contains(service), "{service} is missing in {reason}");
            }
        }
    }

    #[test]
    fn a_start_without_the_session_bus_still_asks_logind() {
        let system = Desktop::with(&[LOGIND]);
        let connection = connected(system.bus.address());

        let hold = hold_on(
            &move |bus| match bus {
                BusType::System => Ok(connection.clone()),
                _ => Err("no session bus".to_owned()),
            },
            false,
            "An agent is working",
        );

        assert!(hold.is_ok());
        assert_eq!(
            system.heard(1),
            [format!(
                "{LOGIND} Inhibit ('idle', 'Arden Code', 'An agent is working', 'block')"
            )]
        );
    }

    #[test]
    fn a_computer_without_a_bus_says_so() {
        let Err(reason) = hold_on(&|_| Err("no bus here".to_owned()), false, "Working") else {
            panic!("nothing could have held it");
        };

        assert!(reason.contains("no bus here"), "{reason}");
    }
}
