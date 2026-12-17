package cn.digitaltart.studio;

public class ApiException extends RuntimeException {
  public final int status;
  public final String code;
  public final boolean retryable;

  public ApiException(int status, String code, String message) {
    this(status, code, message, false);
  }

  public ApiException(int status, String code, String message, boolean retryable) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
  }

  public static ApiException bad(String message) {
    return new ApiException(400, "INVALID_REQUEST", message);
  }

  public static ApiException missing() {
    return new ApiException(404, "NOT_FOUND", "资源不存在");
  }

  public static ApiException conflict(String message) {
    return new ApiException(409, "VERSION_CONFLICT", message);
  }
}
