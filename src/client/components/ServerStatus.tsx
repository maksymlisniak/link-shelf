import { useEffect, useState } from "react";
const ServerStatus = () => {
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((res) => {
        if (!res.ok) throw new Error(`Health check failed: ${res.status}`);
        return res.json();
      })
      .then((data) => setStatus(data as string))
      .catch((error) => setStatus(`Error: ${error.message}`));
  }, []);

  return <p>Server Status: {status ?? "Checking…"}</p>;
};

export default ServerStatus;
