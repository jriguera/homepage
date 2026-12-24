import cockpitSystemdProxyHandler from "./proxy";

const widget = {
  api: "{url}/cockpit/{endpoint}",
  proxyHandler: cockpitSystemdProxyHandler,

  mappings: {
    status: { endpoint: "status" },
    start: { endpoint: "start", method: "POST" },
    stop: { endpoint: "stop", method: "POST" },
    restart: { endpoint: "restart", method: "POST" },
  },
};

export default widget;
