from glob import glob
from setuptools import find_packages, setup


package_name = "auto_dir_operator"

setup(
    name=package_name,
    version="0.1.0",
    packages=find_packages(),
    package_data={"auto_dir_operator": ["static/*"]},
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/" + package_name]),
        ("share/" + package_name, ["package.xml"]),
        ("share/" + package_name + "/launch", glob("launch/*.launch.py")),
        ("share/" + package_name + "/config", glob("config/*.yaml")),
    ],
    install_requires=["setuptools"],
    zip_safe=False,
    maintainer="Blue Panther",
    maintainer_email="th3bl53p4nth3r@gmail.com",
    description="Offline-first browser operator application and ROS 2 edge bridge for AUTO-DIR.",
    license="Apache-2.0",
    entry_points={
        "console_scripts": [
            "auto_dir_operator = auto_dir_operator.service:main",
        ],
    },
)
