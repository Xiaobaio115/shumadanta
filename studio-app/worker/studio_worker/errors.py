class WorkerError(Exception):
    """Only code/retryable cross the process boundary; never raw exception text."""
    def __init__(self, code: str, retryable: bool = False):
        self.code = code
        self.retryable = retryable
        super().__init__(code)
