# Bring the loopback interface up inside a fresh network namespace when iproute2 (ip) is missing.
import fcntl, socket, struct
s=socket.socket(); SIOCGIFFLAGS,SIOCSIFFLAGS=0x8913,0x8914
ifr=struct.pack('16sH14s',b'lo',0,b'\0'*14); flags=struct.unpack('16sH14s',fcntl.ioctl(s,SIOCGIFFLAGS,ifr))[1]
fcntl.ioctl(s,SIOCSIFFLAGS,struct.pack('16sH14s',b'lo',flags|1,b'\0'*14)); print('lo up')
