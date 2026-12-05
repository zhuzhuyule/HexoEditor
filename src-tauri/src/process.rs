//! Stopping child processes and the process groups they lead.
//!
//! `kill(2)` is called directly instead of spawning the `kill` utility: procps
//! parses `kill -TERM -<pgid>` as a signal specification and ends up signalling
//! the caller's own process group, which on Linux terminated HexoEditor itself
//! whenever it tried to stop a child.

/// Sends `signal` to the process group led by `pid`, or to `pid` alone when it
/// leads no group. Returns whether a signal was delivered.
#[cfg(unix)]
pub(crate) fn signal_process_tree(pid: u32, signal: i32) -> bool {
    // `-1` would address every process the caller can signal.
    let Ok(pid) = i32::try_from(pid) else {
        return false;
    };
    if pid <= 1 {
        return false;
    }
    // SAFETY: `kill` only reads its arguments.
    unsafe { libc::kill(-pid, signal) == 0 || libc::kill(pid, signal) == 0 }
}

/// Ends `pid` together with its descendants.
#[cfg(target_os = "windows")]
pub(crate) fn terminate_process_tree(pid: u32) {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let _ = Command::new("taskkill")
        .args(["/PID", &pid.to_string(), "/T", "/F"])
        .creation_flags(CREATE_NO_WINDOW)
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status();
}

#[cfg(all(test, unix))]
mod tests {
    use super::signal_process_tree;
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command};
    use std::time::{Duration, Instant};

    /// Returns whether `child` exits once signalled. Returning at all proves the
    /// caller's own process group was left alone.
    fn exits_once_signalled(mut child: Child, signal: i32) -> bool {
        if !signal_process_tree(child.id(), signal) {
            let _ = child.kill();
            return false;
        }
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            match child.try_wait() {
                Ok(Some(_)) => return true,
                Ok(None) if Instant::now() < deadline => {
                    std::thread::sleep(Duration::from_millis(20));
                }
                _ => {
                    let _ = child.kill();
                    return false;
                }
            }
        }
    }

    #[test]
    fn signals_the_process_group_a_child_leads() {
        let child = Command::new("sleep")
            .arg("30")
            .process_group(0)
            .spawn()
            .expect("spawn sleep");
        assert!(exits_once_signalled(child, libc::SIGTERM));
    }

    #[test]
    fn signals_a_child_that_leads_no_process_group() {
        let child = Command::new("sleep").arg("30").spawn().expect("spawn sleep");
        assert!(exits_once_signalled(child, libc::SIGTERM));
    }

    #[test]
    fn refuses_pids_that_would_signal_every_process() {
        assert!(!signal_process_tree(0, libc::SIGTERM));
        assert!(!signal_process_tree(1, libc::SIGTERM));
    }
}
