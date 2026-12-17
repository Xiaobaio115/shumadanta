package cn.digitaltart.studio;

import com.fasterxml.jackson.databind.JsonNode;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/photos/{photoId}/object-selections")
public class ObjectSelectionController {
  final ObjectSelection selection;

  public ObjectSelectionController(ObjectSelection selection) { this.selection = selection; }

  ResponseEntity<Object> response(Object data, HttpServletRequest request, int status) {
    return ResponseEntity.status(status).cacheControl(CacheControl.noStore())
        .body(Catalog.map("data", data, "requestId", request.getAttribute("requestId")));
  }

  @PostMapping
  Object create(@PathVariable String photoId, @RequestBody JsonNode body, HttpServletRequest request) {
    return response(selection.create(photoId, body), request, 202);
  }

  @GetMapping("/{jobId}")
  Object get(@PathVariable String photoId, @PathVariable String jobId, HttpServletRequest request) {
    return response(selection.get(photoId, jobId), request, 200);
  }
}
