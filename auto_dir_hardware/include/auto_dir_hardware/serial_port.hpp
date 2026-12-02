// A thin POSIX serial port: raw bytes, non-blocking reads.
#ifndef AUTO_DIR_HARDWARE__SERIAL_PORT_HPP_
#define AUTO_DIR_HARDWARE__SERIAL_PORT_HPP_

#include <cstddef>
#include <string>

namespace auto_dir_hardware
{

class SerialPort
{
public:
  SerialPort() = default;
  ~SerialPort() { close(); }
  SerialPort(const SerialPort &) = delete;
  SerialPort & operator=(const SerialPort &) = delete;

  // Opens in raw mode (no echo, no line editing, no CR/LF translation), 8N1, non-blocking.
  bool open(const std::string & device, int baud);
  void close();
  bool is_open() const { return fd_ >= 0; }

  // Reads whatever bytes are waiting, up to n.
  long read_some(char * buf, std::size_t n);
  // Writes all of data, waiting at most timeout_ms for room in the OS buffer.
  bool write_all(const std::string & data, int timeout_ms = 5);

  const std::string & error() const { return error_; }

private:
  int fd_ = -1;
  std::string error_;
};

}  // namespace auto_dir_hardware

#endif  // AUTO_DIR_HARDWARE__SERIAL_PORT_HPP_
