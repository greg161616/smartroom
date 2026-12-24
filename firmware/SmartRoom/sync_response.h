#pragma once

// HTTPClient writes the decoded HTTP body here. The buffer is also used to
// serialize the request before POST, so there is only one payload allocation.
constexpr size_t SYNC_BUFFER_BYTES = 4096;
class SyncResponseBody : public Print {
  uint8_t* data;
  uint32_t started;
  size_t used = 0;
public:
  SyncResponseBody(uint8_t (&buffer)[SYNC_BUFFER_BYTES], uint32_t start)
    : data(buffer), started(start) {}
  bool timedOut() const { return millis() - started >= MAX_RESPONSE_MS; }
  size_t size() const { return used; }
  int availableForWrite() override { return timedOut() ? 0 : SYNC_BUFFER_BYTES - used; }
  bool outputCanTimeout() override { return false; }
  size_t write(uint8_t byte) override { return write(&byte, 1); }
  size_t write(const uint8_t* source, size_t count) override {
    size_t available = availableForWrite();
    if (count > available) count = available;
    memcpy(data + used, source, count);
    used += count;
    return count;
  }
};
