//! Cost of the current default Internet route, as reported by Windows Network List Manager.
//! Query only from a worker. Missing cost/COM service is not permission to transfer data.

use windows::core::Interface;
use windows::Win32::Networking::NetworkListManager::*;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Cost { Unrestricted, Offline, Metered, Unknown }

fn classify(raw: u32) -> Cost {
    match raw {
        v if v == NLM_CONNECTION_COST_UNRESTRICTED.0 as u32 => Cost::Unrestricted,
        v if v & (NLM_CONNECTION_COST_FIXED.0 | NLM_CONNECTION_COST_VARIABLE.0
            | NLM_CONNECTION_COST_OVERDATALIMIT.0 | NLM_CONNECTION_COST_ROAMING.0
            | NLM_CONNECTION_COST_CONGESTED.0 | NLM_CONNECTION_COST_APPROACHINGDATALIMIT.0) as u32 != 0 => Cost::Metered,
        _ => Cost::Unknown,
    }
}

pub(crate) fn current() -> Cost {
    // This runs on our delivery thread; balance S_OK and S_FALSE, but never a failed init.
    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() { return Cost::Unknown; }
        let result = (|| -> windows::core::Result<Cost> {
            let manager: INetworkListManager = CoCreateInstance(&NetworkListManager, None, CLSCTX_ALL)?;
            if !manager.IsConnectedToInternet()?.as_bool() { return Ok(Cost::Offline); }
            let cost: INetworkCostManager = manager.cast()?;
            let mut raw = 0;
            cost.GetCost(&mut raw, std::ptr::null())?;
            Ok(classify(raw))
        })();
        CoUninitialize();
        result.unwrap_or(Cost::Unknown)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn network_cost_requires_positive_unrestricted_answer() {
        assert_eq!(classify(0), Cost::Unknown);
        assert_eq!(classify(1), Cost::Unrestricted);
        for v in [2, 4, 1 | 0x10000, 1 | 0x40000] { assert_eq!(classify(v), Cost::Metered); }
        assert_eq!(classify(1 | (1 << 30)), Cost::Unknown);
    }
}
