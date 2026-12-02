import { utilityProcess } from "electron";
import { fileURLToPath } from "node:url";

const modulePath = fileURLToPath(new URL("./legend-history-task.mjs", import.meta.url));

export function createLegendHistoryReader(directory) {
  const workers = new Map();
  function read(operation, input) {
    const group = ({rosterCsv:"players",strategyCsv:"query",bandCsv:"band"})[operation] ?? operation;
    let worker = workers.get(group);
    if (!worker) {
      const child = utilityProcess.fork(modulePath, [], { serviceName: "传奇历史统计" });
      const jobs = new Map();
      const ready = new Promise(resolve => child.once("spawn", resolve));
      worker = { child, jobs, ready };
      workers.set(group, worker);
      function stop(error) {
        if (workers.get(group) === worker) workers.delete(group);
        for (const job of jobs.values()) job.reject(error);
        jobs.clear();
      }
      child.once("error", stop);
      child.once("exit", () => stop(new Error("历史统计读取已中止。")));
      child.on("message", ({ id, ok, value, error }) => {
        const job = jobs.get(id);
        jobs.delete(id);
        if (ok) job?.resolve(value);
        else job?.reject(new Error(error));
        // Roster pages reuse their player index; analysis reuses its range's deduplicated events.
        if (["dates","trend","rankBand"].includes(group) && !jobs.size) {
          if (workers.get(group) === worker) workers.delete(group);
          child.kill();
        }
      });
    }
    const id = operation === "startCollection" ? operation : JSON.stringify([operation, input]);
    if (worker.jobs.has(id)) return worker.jobs.get(id).promise;
    const promise = new Promise((resolve, reject) => {
      worker.jobs.set(id, { resolve, reject });
      worker.ready.then(() => {
        if (worker.jobs.has(id)) worker.child.postMessage({ id, operation, directory, input });
      }).catch(reject);
    });
    worker.jobs.get(id).promise = promise;
    return promise;
  }
  function close() {
    for (const { child } of workers.values()) child.kill();
  }
  return { read, close };
}
