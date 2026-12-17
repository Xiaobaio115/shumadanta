package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/internal/v1")
public class WorkerController {
  final Jobs jobs;

  public WorkerController(Jobs jobs) {
    this.jobs = jobs;
  }

  Object response(Object data, HttpServletRequest req) {
    return Catalog.map("data", data, "requestId", req.getAttribute("requestId"));
  }

  @PostMapping("/workers/register")
  Object register(@RequestBody JsonNode body, HttpServletRequest req) {
    return response(jobs.register(body), req);
  }

  @PostMapping("/jobs/claim")
  Object claim(@RequestBody JsonNode body, HttpServletRequest req) {
    return response(jobs.claim(body), req);
  }

  @PostMapping("/jobs/{id}/heartbeat")
  Object heartbeat(@PathVariable String id, @RequestBody JsonNode body, HttpServletRequest req) {
    return response(jobs.heartbeat(id, body), req);
  }

  @PostMapping("/jobs/{id}/complete")
  Object complete(@PathVariable String id, @RequestBody JsonNode body, HttpServletRequest req) {
    return response(jobs.complete(id, body), req);
  }

  @PostMapping("/jobs/{id}/fail")
  Object fail(@PathVariable String id, @RequestBody JsonNode body, HttpServletRequest req) {
    return response(jobs.fail(id, body), req);
  }

  @PostMapping("/jobs/{id}/cancelled")
  Object cancelled(@PathVariable String id, @RequestBody JsonNode body, HttpServletRequest req) {
    return response(jobs.cancelled(id, body), req);
  }
}
